import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {copyFileSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {processPlan} from '../deploy/e034/change.mjs';
import {claim,pin,scope} from '../deploy/e034/policy.mjs';
import {stage} from '../deploy/e034/provision.mjs';
import {PlatformRegistry} from '../p0/platform/registry.mjs';
import {approvalBytes,digest,openActivation} from '../p0/platform/activation.mjs';
import {createProposal} from '../tools/monitoring-kit/exchange.mjs';
import {prepare,decisionBytes,validateDraft} from '../tools/monitoring-kit/plan.mjs';

const examples='docs/integration/examples/';
const base=examples+'vite-ai.manifest.json',extra=examples+'vite-ai.queue-demo.json';
const baseline=createProposal('test','-',base);
const {publicKey,privateKey}=generateKeyPairSync('ed25519');
const pem=publicKey.export({format:'pem',type:'spki'});
const signature=value=>sign(null,value,privateKey).toString('base64');
const key=()=>randomBytes(32).toString('hex');
function grant(target) {
  const token=key(),reader=key();
  const approval=claim(Date.now(),reader,digest(token));
  if(target)Object.assign(approval,{resources:target.resources,manifestSha256:target.next.sha256,planRevision:target.plan});
  return {token,reader,raw:{approval,reader,signature:signature(approvalBytes(approval))}};
}
function fixture(t) {
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'e037-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const first=grant();
  stage(dir,first.raw,pem,baseline,'authorize-test');
  const db=join(dir,'platform.sqlite');
  const run=fn=>{
    const r=new PlatformRegistry(db);
    try{return fn(r);}finally{r.close();}
  };
  const review=q=>processPlan(dir,pem,q,'review-test');
  async function authorize(q) {
    const {reviewId}=review(q);
    await delay(5);
    const {token,reader,raw}=grant(validateDraft(q));
    const proof=signature(decisionBytes(q,reviewId,raw.approval));
    return {token,reader,envelope:{request:q,reviewId,grant:raw,proof}};
  }
  const apply=e=>processPlan(dir,pem,e,'approve-test');
  const check=e=>processPlan(dir,pem,e,'validate-change');
  const fingerprint=()=>['platform.sqlite','activation.json'].map(f=>digest(readFileSync(join(dir,f))));
  return {dir,first,db,run,review,authorize,apply,check,fingerprint};
}
function update(q,fn) {
  const request=structuredClone(q),p=request.proposal;
  const m=JSON.parse(p.manifest_json);
  fn(m,p);
  p.manifest_json=JSON.stringify(m);
  p.manifest_sha256=digest(p.manifest_json);
  return request;
}
test('E037 review and dry validation never write, sign only the reviewed candidate, refuse stale, tampered or replayed input',async t=>{
  const f=fixture(t),q=prepare(pin,base,extra),before=f.fingerprint();
  const report=f.review(q);
  assert.equal(report.remainingPoints,176);
  assert.deepEqual(report.diff.added,['wechat_execution']);
  const {envelope:e}=await f.authorize(q);
  assert(f.check(e).ok);
  assert.deepEqual(f.fingerprint(),before);
  for(const patch of [{reviewId:'0'.repeat(64)},{proof:e.proof.slice(1)},{extra:true},
    {grant:{...e.grant,reader:key()}},{request:{...q,base_plan_revision:key()}},
    {request:{...q,id:'0'.repeat(32)}},{request:{...q,environment:'production'}}]){
    assert.throws(()=>f.apply({...e,...patch}));
    assert.deepEqual(f.fingerprint(),before);
  }
  assert.throws(()=>processPlan(f.dir,pem,e,'validate-change',Date.now()+901000),/invalid_grant/);
  assert.throws(()=>f.review({...q,created_ms:Date.now()-86400000}),/expired/);
  assert.equal(f.apply(e).planRevision,report.planRevision);
  assert.throws(()=>f.apply(e),/base_conflict/);
  assert.equal(f.run(db=>db.grantHistory(scope.installationId,'reader').length),2);
});
test('E037 test policy rejects undeclared sources, short intervals, incompatible changes and planned overages',t=>{
  const f=fixture(t),q=prepare(pin,base,extra);
  assert.throws(()=>f.review(update(q,m=>m.definitions[2].source_alias='unlisted')),/source_not_approved/);
  assert.throws(()=>f.review(update(q,m=>m.definitions[2].interval_seconds=60)),/source_too_frequent/);
  assert.throws(()=>f.review(update(q,m=>m.definitions[0].count_unit='task')),/major_version_required/);
  assert.throws(()=>f.review(update(q,(m,p)=>{
    m.resources.push({...m.resources.at(-1),key:'moment-execution'});
    m.definitions.push({...m.definitions.at(-1),id:'moment_execution',resource:'moment-execution',
      source_alias:'moment_execution_summary',interval_seconds:600,sample:'moment.sample.json'});
    p.samples.push({...p.samples.at(-1),task_key:'moment-execution'});
    m.definitions[1].dimensions={channel:['a','b']};
    p.samples[1].dimensions={channel:'a'};
  })),/quota_exceeded/);
});
test('E037 carries unchanged evidence, rotates both identities, preserves usage and never relabels old batches',async t=>{
  const f=fixture(t),q=prepare(pin,base,extra);
  const prior=openActivation(f.dir,pem);
  const b=JSON.parse(readFileSync('docs/integration/wire/batch.json'));
  b.plan_revision=pin;
  const next=await f.authorize(q);
  f.run(db=>db.accept(f.first.token,b));
  f.apply(next.envelope);
  assert(!prior.current());
  const a=openActivation(f.dir,pem);
  f.run(db=>{
    assert.throws(()=>db.read(f.first.reader),/unauthorized/);
    assert.throws(()=>db.accept(f.first.token,b),/unauthorized/);
    assert.throws(()=>db.accept(next.token,b),/plan_mismatch/);
    const data=db.diagnostics(next.reader,Date.now(),a.approval);
    assert.equal(data.series.length,3);
    assert(data.series[0].evidenceId);
    assert.equal(data.series[2].state,'awaiting_first');
    assert.equal(data.utcPoints.used,2);
    assert.equal(data.lastStoredAt,null);
    assert.equal(data.plan.revision,'1.1.1');
    assert(!JSON.stringify(data).includes(a.approval.readerDigest));
    assert.deepEqual(db.resourceScope(next.reader,a.approval).resources,['approval-notice','wechat-execution']);
  });
  assert(!readFileSync(f.db).includes(next.token));
  const renewal=prepare(a.approval.planRevision,null,extra);
  const first=await f.authorize(renewal),stale=await f.authorize(renewal);
  f.apply(first.envelope);
  assert.throws(()=>f.apply(stale.envelope),/request_already_decided/);
  assert.equal(f.run(db=>db.reception(first.reader).utcPoints.used),2);
});
test('E037 retirement, explicit renewal after disable and forward restore do not revive credentials or retired evidence',async t=>{
  const f=fixture(t),addition=prepare(pin,base,extra);
  const approved=await f.authorize(addition);
  const changed=f.apply(approved.envelope);
  const plan=changed.planRevision;
  const b=JSON.parse(readFileSync('docs/integration/wire/batch.json'));
  b.plan_revision=plan;
  b.events=[{...b.events[0],definition_id:'wechat_execution',resource_key:'wechat-execution',sample:addition.proposal.samples[2]}];
  f.run(db=>assert.equal(db.accept(approved.token,b).status,'stored'));
  for(const name of ['approval-notice.sample.json','notice-send.sample.json','wechat-demo.sample.json'])
    copyFileSync(join(examples,name),join(f.dir,name));
  function revision(file,revision) {
    const path=join(f.dir,revision+'.json');
    writeFileSync(path,JSON.stringify({...JSON.parse(readFileSync(file)),revision}));
    return path;
  }
  const reduced=revision(base,'1.1.2'),restored=revision(extra,'1.1.3');
  const retirement=prepare(plan,extra,reduced);
  const next=await f.authorize(retirement);
  const retired=f.apply(next.envelope);
  f.run(db=>{
    assert.equal(db.read(next.reader).checks.length,2);
    assert.doesNotMatch(JSON.stringify(db.diagnostics(next.reader,Date.now(),next.envelope.grant.approval)),/wechat_execution|wechat-execution/);
  });
  const restore=prepare(retired.planRevision,reduced,restored);
  assert.throws(()=>f.review(update(restore,m=>m.definitions[2].count_unit='group_delivery')),/major_version_required/);
  rmSync(join(f.dir,'activation.json'));
  stage(f.dir,null,pem,baseline,'disable-test');
  assert.throws(()=>f.review(restore),/renew_before_change/);
  const renewed=await f.authorize(prepare(retired.planRevision,null,reduced));
  f.apply(renewed.envelope);
  const again=await f.authorize(restore);
  assert.notEqual(f.apply(again.envelope).planRevision,plan);
  f.run(db=>{
    assert.equal(db.read(again.reader).checks[2].quality,'missing');
    assert.equal(db.reception(again.reader).utcPoints.used,1);
    assert.throws(()=>db.read(next.reader),/unauthorized/);
  });
});
test('E037 altered role verifier fails preflight before a plan change',async t=>{
  const f=fixture(t),q=prepare(pin,base,extra);
  const {envelope}=await f.authorize(q);
  const db=new DatabaseSync(f.db);
  db.prepare("UPDATE e033_roles SET token_hash=? WHERE role='reader'").run(key());
  db.close();
  assert.throws(()=>f.apply(envelope),/grant_mismatch/);
  assert.equal(f.run(r=>r.collectorPlan(f.first.token,scope).plan_revision),pin);
});
test('E037 a SQLite collision after superseding the old plan rolls the entire change back',async t=>{
  const f=fixture(t),q=prepare(pin,base,extra);
  const {envelope}=await f.authorize(q);
  const db=new DatabaseSync(f.db);
  db.prepare(`INSERT INTO e033_changes(installation,sha,revision,plan,candidate,changes,state,requested)
    SELECT installation,?,'0.9.0',?,candidate,changes,'rejected',requested FROM e033_changes WHERE state='active'`)
    .run(key(),envelope.grant.approval.planRevision);
  db.close();
  assert.throws(()=>f.apply(envelope),/UNIQUE/);
  assert(openActivation(f.dir,pem).current());
  f.run(registry=>{
    assert.equal(registry.collectorPlan(f.first.token,scope).plan_revision,pin);
    assert.equal(registry.resourceScope(f.first.reader).resources.length,1);
  });
});
