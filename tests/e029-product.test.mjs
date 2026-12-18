import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {prepareProduct} from '../scripts/release/e029/product.mjs';
import {IdentityStore} from '../p0/identity/store.mjs';
import {readBusinessMonitoring} from '../p0/identity/monitoring.mjs';
import {HostReceiver} from '../p0/collector/receiver.mjs';
import {clientConfig} from '../p0/collector/client.mjs';
import {hash,read} from '../p0/alpha/release.mjs';

const scope = {businessId:'vite-ai',environment:'production'};
const original = {...scope,environment:'test'};
const now = 1_000_000;
const host = {schema_version:1,stream_id:'a'.repeat(32),sequence:1,observed_at:now,
  values:{cpu:0.2,memory:0.3,disk:0.4,inode:0.1,uptime:1200}};
const pass = {state:'pass',reason:'ok'};
const app = {...host,values:{healthProfile:'product-v1',service:{...pass,unit:'viteai-product.service',restarts:0},
  live:pass,ready:pass,task:null,taskError:'not_configured'}};
const secret = dir => readFileSync(resolve(dir,'A/installation-token.txt'),'utf8');
const identity = source => new IdentityStore(resolve(source,'identity.sqlite'),()=>10000);
const receiver = source => new HostReceiver(resolve(source,'receiver.sqlite'));
const session = (i,subject) => i.redeem(i.issue(subject,subject+':'+Buffer.alloc(32,3).toString('base64'))).token;
const hashes = dir => ['identity','receiver'].map(n=>hash(resolve(dir,n+'.sqlite')));
function fixture(t) {
  const dir = mkdtempSync(resolve(realpathSync(tmpdir()),'e029-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const source = resolve(dir,'input');
  mkdirSync(source,{mode:0o700});
  const i = identity(source), r = receiver(source);
  try {
    i.enroll({subjects:['alice','bob'], businesses:[{id:'vite-ai',environment:'test',name:'vite-ai'}],
      grants:['alice','bob'].map(subject=>({subject,...original}))});
    const token = r.provision({id:'old-test',...original,ttlMs:180000});
    r.accept(token,host,now);
    return {dir,source,token,subject:'alice',operation:'enroll',destination:resolve(dir,'out')};
  } finally { r.close(); i.close(); }
}
function stage({source,subject,operation,destination}) {
  const request = {source,subject,operation};
  const preview = prepareProduct(request);
  return prepareProduct({...request,expected:preview.revision,destination});
}
function modify(source, file, sql) {
  const db = new DatabaseSync(resolve(source,file+'.sqlite'));
  try {db.exec(sql);} finally {db.close();}
}

test('E029 previews and stages only the named viewer and both streams, preserving test data and denying other users', async t=>{
  const c = fixture(t);
  const before = hashes(c.source);
  const preview = prepareProduct({source:c.source,subject:c.subject,operation:c.operation});
  assert.deepEqual(preview.changes,['register','grant','install','configure']);
  assert.equal(existsSync(c.destination),false);
  assert.deepEqual(hashes(c.source),before);
  const result = stage(c);
  assert.equal(result.activated,false);
  assert.equal(result.staged,true);
  assert.deepEqual(hashes(c.source),before);
  const dir = resolve(c.destination,'B');
  const key = secret(c.destination);
  const keyPath = resolve(c.destination,'A/installation-token.txt');
  assert.equal(lstatSync(keyPath).mode & 0o777,0o600);
  const config = read(resolve(c.destination,'A/collector.json'));
  assert.equal(clientConfig({...config,credentialFile:keyPath}).endpoint,'https://mily.midimily.com:8447/collector/v1/host');
  assert.equal(config.application.baseUrl,'http://127.0.0.1:3002');
  assert.equal(config.application.summaryFile,null);
  for (const item of [result,config,read(resolve(c.destination,'receiver-plan.json')),read(resolve(c.destination,'staged.json'))])
    assert.ok(!JSON.stringify(item).includes(key));
  const audit = new DatabaseSync(resolve(dir,'identity.sqlite'));
  try {
    const rows = audit.prepare("SELECT action,scopes_json,target FROM audit WHERE action LIKE 'product.%' ORDER BY sequence").all();
    assert.deepEqual(rows.map(r=>r.action),['product.register','product.grant','product.install','product.configure']);
    assert.equal(rows[1].target,'alice');
    assert.ok(rows.every(row=>row.scopes_json === JSON.stringify([scope])));
    assert.ok(!JSON.stringify(rows).includes(key));
  } finally {audit.close();}
  const i = identity(dir), r = receiver(dir);
  try {
    const alice = session(i,'alice'), bob = session(i,'bob');
    const view = (user,s) => readBusinessMonitoring(i,r,user,s,()=>now);
    assert.equal((await view(alice,scope)).coverage.fresh,0);
    assert.equal((await view(alice,scope)).health,'unknown');
    assert.equal((await view(bob,original)).coverage.fresh,5);
    await assert.rejects(view(bob,scope),/business_not_found/);
    r.authenticate(c.token);
    assert.equal(r.accept(key,host,now).status,'stored');
    assert.equal(r.acceptApplication(key,app,now).status,'stored');
    assert.equal((await view(alice,scope)).coverage.fresh,5);
    const application = await readBusinessMonitoring(i,{read:(s,at)=>r.readApplication(s,at)},alice,scope,()=>now);
    assert.equal(application.coverage.fresh,3);
    assert.equal(application.health,'unknown');
    assert.equal((await view(alice,original)).source.installationId,'old-test');
  } finally {r.close();i.close();}
  const retry = resolve(c.dir,'retry');
  assert.deepEqual(stage({...c,source:dir,destination:retry}).changes,[]);
  assert.throws(()=>stage({...c,subject:'bob',source:dir,destination:retry}),/unauthorized/);
  assert.equal(existsSync(retry),false);
  assert.throws(()=>stage(c),/EEXIST/);
  assert.equal(secret(c.destination),key);
});

test('E029 rotation invalidates only the old production token in the candidate and preserves deduplication',t=>{
  const c = fixture(t);
  stage(c);
  const source = resolve(c.destination,'B'), first = secret(c.destination);
  const before = receiver(source);
  try { before.accept(first,host,now); } finally {before.close();}
  const rotated = resolve(c.dir,'rotation');
  stage({...c,source,operation:'rotate',destination:rotated});
  const second = secret(rotated);
  const next = receiver(resolve(rotated,'B'));
  try {
    assert.throws(()=>next.authenticate(first),/installation_invalid/);
    next.authenticate(c.token);
    assert.equal(next.accept(second,host,now).status,'duplicate');
  } finally {next.close();}
  const revoked = resolve(c.dir,'revoked');
  stage({...c,source:resolve(rotated,'B'),operation:'revoke-collector',destination:revoked});
  const r = receiver(resolve(revoked,'B'));
  try {
    assert.throws(()=>r.authenticate(second),/installation_invalid/);
    assert.equal(r.read(scope,now).source.state,'revoked');
    r.authenticate(c.token);
  } finally {r.close();}
  assert.equal(existsSync(resolve(revoked,'A')),false);
  assert.throws(()=>stage({...c,source:resolve(revoked,'B'),destination:resolve(c.dir,'again')}),/revoked/);
});

test('E029 view revocation preserves test access, cannot be undone by replay and never issues a credential',t=>{
  const c = fixture(t);
  stage(c);
  const revoked = resolve(c.dir,'revoke-view');
  stage({...c,source:resolve(c.destination,'B'),operation:'revoke-view',destination:revoked});
  const source = resolve(revoked,'B');
  const db = new DatabaseSync(resolve(source,'identity.sqlite'));
  try {
    assert.deepEqual(db.prepare("SELECT environment FROM grants WHERE subject='alice'").all().map(x=>x.environment),['test']);
    assert.equal(db.prepare("SELECT count(*) n FROM revocation_jobs WHERE subject='alice'").get().n,1);
  } finally {db.close();}
  assert.equal(existsSync(resolve(revoked,'A')),false);
  assert.throws(()=>stage({...c,source,destination:resolve(c.dir,'again')}),/pending/);
});

test('E029 fails closed on a changed preview, wrong account, missing permission or live files',t=>{
  const c = fixture(t);
  const req = {source:c.source,subject:c.subject,operation:'enroll'};
  const expected = prepareProduct(req).revision;
  assert.throws(()=>prepareProduct({...req,destination:c.destination}),/Preview required/);
  assert.throws(()=>prepareProduct({...c,subject:'bob',expected}),/Preview changed/);
  assert.throws(()=>stage({...c,subject:'absent'}),/unavailable/);
  const i = identity(c.source);
  try { i.revoke('alice'); } finally { i.close(); }
  assert.throws(()=>prepareProduct({...c,expected}),/Preview changed/);
  assert.throws(()=>stage(c),/unavailable/);
  writeFileSync(resolve(c.source,'identity.sqlite-wal'),'uncheckpointed');
  assert.throws(()=>stage(c),/detached/);
  assert.equal(existsSync(c.destination),false);
});

test('E029 refuses to publish either side after an audit or receiver failure',t=>{
  for (const [file,sql] of [
    ['identity',"CREATE TRIGGER reject_audit BEFORE INSERT ON audit BEGIN SELECT RAISE(IGNORE); END"],
    ['receiver',"CREATE TRIGGER reject_plan BEFORE INSERT ON application_plans BEGIN SELECT RAISE(ABORT,'no plan'); END"],
  ]) {
    const c = fixture(t);
    modify(c.source,file,sql);
    const before = hashes(c.source);
    assert.throws(()=>stage(c), /Missing audit record|no plan/);
    assert.deepEqual(hashes(c.source),before);
    assert.equal(existsSync(c.destination),false);
  }
});

test('E029 refuses partial production state, wrong installation scope and incompatible receiver plans',t=>{
  for (const [file,sql,reason] of [
    ['identity',"DELETE FROM grants WHERE environment='production'",/unauthorized/],
    ['receiver',"UPDATE installations SET environment='other' WHERE environment='production'",/conflict/],
    ['receiver',"DELETE FROM application_plans",/plan conflict/],
    ['receiver',"UPDATE application_plans SET body=json_set(body,'$.serviceUnit','other.service')",/plan conflict/],
    ['receiver',"PRAGMA user_version=99",/Invalid product database/],
  ]) {
    const c = fixture(t);
    stage(c);
    const source = resolve(c.destination,'B'), destination = resolve(c.dir,'retry');
    modify(source,file,sql);
    const before = hashes(source);
    assert.throws(()=>stage({...c,source,destination}),reason);
    assert.equal(existsSync(destination),false);
    assert.deepEqual(hashes(source),before);
  }
});

test('E029 withdrawal removes only the new viewer and credential and preserves later samples and audit', t => {
  const c = fixture(t);
  stage(c);
  const source = resolve(c.destination,'B'), key = secret(c.destination);
  const r = receiver(source);
  try {r.accept(key,host,now);} finally {r.close();}
  const out = resolve(c.dir,'withdraw');
  stage({...c,source,operation:'withdraw',destination:out});
  const rolled = resolve(out,'B');
  const after = receiver(rolled);
  try {
    assert.throws(()=>after.authenticate(key),/installation_invalid/);
    after.authenticate(c.token);
    assert.equal(after.read(original,now).coverage.fresh,5);
    assert.equal(after.read(scope,now).source.state,'revoked');
  } finally {after.close();}
  const audit = new DatabaseSync(resolve(rolled,'identity.sqlite'));
  try {
    assert.equal(audit.prepare("SELECT count(*) n FROM grants WHERE environment='production'").get().n,0);
    assert.equal(audit.prepare("SELECT count(*) n FROM grants WHERE environment='test'").get().n,2);
    assert.equal(audit.prepare("SELECT count(*) n FROM audit WHERE action IN ('product.revoke-collector','grant.revoke')").get().n,2);
  } finally {audit.close();}
  const history = new DatabaseSync(resolve(rolled,'receiver.sqlite'));
  try { assert.equal(history.prepare('SELECT count(*) n FROM samples').get().n,2); }
  finally {history.close();}
  assert.equal(existsSync(resolve(out,'A')),false);
});
