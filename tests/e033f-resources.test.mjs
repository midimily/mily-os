import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,
  renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {approvalBytes,openActivation} from '../p0/platform/activation.mjs';
import {openResources} from '../p0/platform/runtime.mjs';
import {resourceView} from '../p0/alpha/resource-panel.js';
import {PlatformRegistry} from '../p0/platform/registry.mjs';
import {authority} from '../scripts/release/e033f/fixture.mjs';
import {createProposal} from '../tools/monitoring-kit/exchange.mjs';

const scope={businessId:'vite-ai',environment:'test',installationId:'trial'};
const business={id:scope.businessId,environment:scope.environment};
const origin='https://mily.midimily.com:8447',manifest='docs/integration/examples/vite-ai.manifest.json';

function fixture(t) {
  const instance=mkdtempSync(join(realpathSync(tmpdir()),'mily-resources-'));
  t.after(()=>rmSync(instance,{recursive:true,force:true}));
  const dir=join(instance,'resources'),file=join(dir,'activation.json'),database=join(dir,'platform.sqlite');
  mkdirSync(dir,{mode:0o700});
  const db=new PlatformRegistry(database);
  const keys=db.enroll({...scope,ttlMs:180000,maxSeries:8,maxDailyPoints:2000,sources:[
    {resource:'approval-notice',alias:'approval_summary',template:'task.v1',minimumSeconds:60},
    {resource:'approval-notice',alias:'notification_windows',template:'ratio.v1',minimumSeconds:900}]});
  const proposal=db.propose(keys.publisher,createProposal('test','-',manifest));
  const plan=db.decide(keys.reviewer,proposal.manifest_sha256,'approve');
  const signer=authority();
  const raw=signer.issue({scope,keys,plan,subject:'operator',resources:['approval-notice']});
  const save=value=>writeFileSync(file,JSON.stringify(value),{mode:0o600});
  save(raw);
  const batch=JSON.parse(readFileSync('docs/integration/wire/batch.json'));
  batch.plan_revision=plan.plan_revision;
  const [task,ratio]=batch.events.map(e=>e.sample);
  task.observed_at=task.last_heartbeat_at=ratio.observed_at=ratio.window_end=Date.now();
  ratio.window_start=ratio.window_end-900000;
  const open=()=>openActivation(dir,signer.pem);
  const run=()=>openResources({origin},signer.pem,instance);
  return {dir,database,file,raw,save,signer,open,run,db,keys,batch};
}

test('test activation pins issuer, audience, subject, exact resource set, reader and validity window',t=>{
  const {db,open,signer,dir,raw,save}=fixture(t);
  db.close();
  const p=raw.approval;
  assert.deepEqual(open().scope,scope);
  assert.throws(()=>openActivation(dir,authority().pem),/invalid_activation/);
  let clock=p.issuedAt-1;
  const read=()=>openActivation(dir,signer.pem,()=>clock);
  assert.throws(read,/invalid_activation/);
  clock++;
  const live=read();
  assert(live.current());
  clock=p.expiresAt;
  assert(!live.current());
  assert.throws(read,/invalid_activation/);
  for(const patch of [{environment:'production'},{audience:'other'},{resources:['z','z']},
    {expiresAt:p.issuedAt+30*86400000+1},{extra:true},{readerDigest:p.collectorDigest}])
    assert.throws(()=>approvalBytes({...p,...patch}),/invalid_activation/);
  for(const patch of [{subject:'other'},{resources:['other']},{installationId:'replaced'},{planRevision:'a'.repeat(64)}]){
    save({...raw,approval:{...p,...patch}});
    assert.throws(open,/invalid_activation/);
  }
  save({...raw,reader:'b'.repeat(64)});
  assert.throws(open,/invalid_activation/);
});

test('missing, replaced, unsafe and unrecognized stores cannot auto-provision an extension',t=>{
  const {db,run,open,database,dir,file}=fixture(t);
  db.close();
  const a=open();
  renameSync(database,database+'.old');
  assert.equal(run(),null);
  assert(!existsSync(database));
  copyFileSync(database+'.old',database);
  assert(!a.current());
  const live=open();
  chmodSync(dir,0o755);
  assert(!live.current());
  chmodSync(dir,0o700);
  chmodSync(file,0o640);
  assert.equal(run(),null);
  chmodSync(file,0o600);
  writeFileSync(database,'unrecognized');
  assert.equal(run(),null);
  assert.equal(readFileSync(database,'utf8'),'unrecognized');
  renameSync(database,database+'.bad');
  symlinkSync(database+'.old',database);
  assert.equal(run(),null);
  renameSync(dir,dir+'-off');
  assert.equal(run(),null);
  assert(!existsSync(dir));
});

test('changing plan or permission does not silently widen the signed grant',t=>{
  const {db,raw,keys,run,batch}=fixture(t);
  try {
    const p=raw.approval;
    for(const patch of [{resources:['elsewhere']},{businessId:'other'},{installationId:'other'}])
      assert.throws(()=>db.resourceScope(keys.reader,{...p,...patch}),/scope_denied/);
    const pending=db.propose(keys.publisher,createProposal('test',manifest,'docs/integration/examples/vite-ai.changed.json'));
    assert.equal(db.collectorPlan(keys.collector,scope,p).plan_revision,p.planRevision);
    db.decide(keys.reviewer,pending.manifest_sha256,'approve');
    assert.throws(()=>db.collectorPlan(keys.collector,scope,p),/plan_mismatch/);
    assert.throws(()=>db.accept(keys.collector,batch,Date.now(),p),/plan_mismatch/);
    assert.throws(()=>db.dashboard(keys.reader,Date.now(),p),/plan_mismatch/);
    assert.equal(run(),null);
    assert(db.read(keys.reader).checks.every(x=>!x.evidenceId));
  } finally {db.close();}
});

test('a switched activation between body chunks refuses the commit and leaves the v1 handler available',async t=>{
  const {run,keys,batch,db,file}=fixture(t);
  const routes=run();
  try {
    assert(routes);
    const raw=Buffer.from(JSON.stringify(batch));
    async function* body() {
      yield raw.subarray(0,10);
      renameSync(file,file+'.offline');
      yield raw.subarray(10);
    }
    const headers={host:new URL(origin).host,authorization:'Bearer '+keys.collector,
      'content-length':String(raw.length),'content-type':'application/json'};
    const req=Object.assign(Readable.from(body()),{headers,url:'/collector/v2/batches',method:'POST',
      headersDistinct:Object.fromEntries(Object.entries(headers).map(([k,v])=>[k,[v]])),
      socket:{encrypted:true,servername:new URL(origin).hostname}});
    const res={setHeader(){},writeHead(n){this.status=n;},end(data){this.value=JSON.parse(data);}};
    await routes.handle(req,res,assert.fail);
    assert.equal(res.status,403);
    assert.equal(res.value.error,'activation_inactive');
    assert(db.read(keys.reader).checks.every(x=>!x.evidenceId));
    assert.equal(await routes.handle({url:'/collector/v1/application'},res,()=>42),42);
  } finally {routes?.close();db.close();}
});

test('resource view keeps scope, unknown, empty, zero samples, partial and expiry separate',t=>{
  const {db,keys,batch,raw}=fixture(t);
  try {
    const now=Date.now();
    const read=()=>({...db.dashboard(keys.reader,now),authorizationExpiresAt:raw.approval.expiresAt});
    assert(resourceView(read(),business,0).checks.every(c=>c.value===null&&c.quality==='missing'));
    batch.events[1].sample.counts={sent:0,failed:0,unknown:0};
    db.accept(keys.collector,batch,now);
    const data=read(),{checks,nextMs}=resourceView(data,business,0);
    assert.equal(checks.find(c=>c.template==='ratio.v1').quality,'no_samples');
    assert.equal(checks.find(c=>c.template==='task.v1').quality,'partial');
    assert.equal(checks.find(c=>c.template==='task.v1').value.lastSuccessAt,null);
    assert.equal(resourceView(data,business,nextMs).checks.find(c=>c.template==='task.v1').quality,'expired');
    assert.throws(()=>resourceView(data,{...business,environment:'production'},0),/invalid_projection/);
    assert.throws(()=>resourceView({...data,health:'healthy'},business,0),/invalid_projection/);
    assert.throws(()=>resourceView(data,business,data.authorizationExpiresAt-now),/activation_expired/);
    assert.deepEqual(resourceView({...data,checks:[],coverage:{expected:0}},business,0).checks,[]);
  } finally {db.close();}
});
