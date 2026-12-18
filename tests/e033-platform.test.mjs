import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {PlatformRegistry} from '../p0/platform/registry.mjs';
import {Readable} from 'node:stream';
import {createLabServer,openLab} from '../p0/platform/http.mjs';
import {createProposal,matchReceipt} from '../tools/monitoring-kit/exchange.mjs';
import {matchBatchReceipt} from '../tools/monitoring-kit/batch.mjs';

const policy={
  businessId:'vite-ai',environment:'test',installationId:'lab',ttlMs:180000,
  maxSeries:8,maxDailyPoints:2000,
  sources:[
    {resource:'approval-notice',template:'task.v1',alias:'approval_summary',minimumSeconds:60,requiredId:'approval_delivery'},
    {resource:'approval-notice',template:'ratio.v1',alias:'notification_windows',minimumSeconds:900}
  ]
};
const path=name=>'docs/integration/examples/vite-ai.'+name+'.json';
const change=(name='manifest',base=null)=>createProposal('test',base?path(base):'-',path(name));
function edit(change,fn) {
  const m=JSON.parse(change.manifest_json);
  fn(m);
  const manifest_json=JSON.stringify(m);
  return {...change,manifest_json,manifest_sha256:createHash('sha256').update(manifest_json).digest('hex')};
}
function setup(t,config={}) {
  const db=new PlatformRegistry(':memory:');
  t.after(()=>db.close());
  const k=db.enroll({...policy,...config});
  return {db,k,activate:p=>activate(db,k,p)};
}
function activate(db,k,p) {
  const receipt=db.propose(k.publisher,p);
  assert.equal(receipt.state,'pending');
  const active=db.decide(k.reviewer,receipt.manifest_sha256,'approve');
  assert.equal(matchReceipt(p,active).state,'active');
  return active;
}
const batch=plan_revision=>({...JSON.parse(readFileSync('docs/integration/wire/batch.json')),plan_revision});
const now=batch('').events[0].sample.observed_at;

test('E033 actor, environment, resource, source, pinned definition and calculated costs are enforced on B',t=>{
  const {db,k}=setup(t);
  const q=change();
  assert.throws(()=>db.propose(k.reader,q),/role_denied/);
  assert.throws(()=>db.propose(k.publisher,{...q,environment:'production'}),/scope_denied/);
  assert.throws(()=>db.propose(k.publisher,edit(q,m=>m.project_key='elsewhere')),/scope_denied/);
  assert.throws(()=>db.propose(k.publisher,edit(q,m=>m.resources.push({...m.resources[0],key:'other'}))),/resource_denied/);
  assert.throws(()=>db.propose(k.publisher,edit(q,m=>m.definitions[1].source_alias='other')),/source_denied/);
  assert.throws(()=>db.propose(k.publisher,edit(q,m=>m.definitions[0].id='replacement')),/required_definition_missing/);
  const cfg={...policy,environment:'other',installationId:'other',maxDailyPoints:1500};
  const other=db.enroll(cfg);
  assert.throws(()=>db.propose(other.publisher,{...q,environment:'other'}),/quota_exceeded/);
  const pending=db.propose(k.publisher,q);
  assert.deepEqual(db.propose(k.publisher,q),pending);
  assert.throws(()=>db.inspect(k.publisher,q.manifest_sha256),/role_denied/);
  assert.throws(()=>db.decide(k.publisher,q.manifest_sha256,'approve'),/role_denied/);
  assert.throws(()=>db.status(other.reviewer,q.manifest_sha256),/change_not_found/);
  assert.throws(()=>db.accept(k.collector,batch('a'.repeat(64))),/no_active_plan/);
  const inspect=db.inspect(k.reviewer,q.manifest_sha256);
  assert.equal(inspect.report.dailyPoints,1536);
  assert.doesNotMatch(JSON.stringify(inspect),/counts|last_heartbeat_at/);
  assert.equal(db.decide(k.reviewer,q.manifest_sha256,'reject').reason,'review_rejected');
  assert.throws(()=>db.decide(k.reviewer,q.manifest_sha256,'approve'),/decision_conflict/);
});

test('E033 revoked participants block new changes even if the publishing role remains valid',t=>{
  const {db,k,activate}=setup(t);
  const original=activate(change('base'));
  const pending=db.propose(k.publisher,change('manifest','base'));
  db.revoke('lab','collector');
  assert.equal(db.status(k.publisher,pending.manifest_sha256).reason,'grant_revoked');
  assert.throws(()=>db.propose(k.publisher,change('changed','base')),/grant_revoked/);
  assert.throws(()=>db.decide(k.reviewer,pending.manifest_sha256,'approve'),/decision_conflict/);
  assert.deepEqual(db.status(k.publisher),original);
});

test('E033 parallel submissions, stale bases, revision reuse and revocation cannot promote a stale candidate',t=>{
  const {db,k,activate}=setup(t);
  const a=change('base'), b=change();
  db.propose(k.publisher,b);
  const active=activate(a);
  assert.deepEqual(db.decide(k.reviewer,a.manifest_sha256,'approve'),active);
  assert.deepEqual(db.status(k.collector),active);
  assert.equal(db.status(k.publisher,b.manifest_sha256).reason,'base_conflict');
  assert.throws(()=>db.decide(k.reviewer,b.manifest_sha256,'approve'),/decision_conflict/);
  assert.throws(()=>db.propose(k.publisher,change('changed','manifest')),/base_conflict/);
  assert.throws(()=>db.propose(k.publisher,edit(change('manifest','base'),m=>m.owner='other')),/revision_conflict/);
  const c=change('changed','base');
  db.propose(k.publisher,c);
  assert.equal(db.revoke('lab','publisher'),1);
  assert.throws(()=>db.status(k.publisher),/unauthorized/);
  assert.equal(db.status(k.reviewer,c.manifest_sha256).reason,'grant_revoked');
  assert.deepEqual(db.status(k.collector),active);
  db.revoke('lab','collector');
  assert.throws(()=>db.accept(k.collector,batch(active.plan_revision)),/unauthorized/);
});

test('E033 upgrade, retirement and forward restore preserve only unchanged evidence and original expiry',t=>{
  const {db,k,activate}=setup(t);
  const a=activate(change());
  const first=batch(a.plan_revision);
  db.accept(k.collector,first,now);
  const old=db.read(k.reader,now).checks;
  const b=activate(change('changed','manifest'));
  assert.equal(db.status(k.publisher,a.manifest_sha256).state,'superseded');
  assert.throws(()=>db.accept(k.collector,first,now+1000),/plan_mismatch/);
  const current=db.read(k.reader,now+5000).checks;
  assert.deepEqual(current[0],old[0]);
  assert.equal(current[1].quality,'missing');
  assert.equal(current[1].definitionVersion,'2.0.0');
  const retired=activate(change('retired','changed'));
  assert.equal(db.read(k.reader,now).coverage.expected,1);
  const stale=edit(change(),m=>m.revision='1.4.0');
  stale.base_sha256=retired.manifest_sha256;
  assert.throws(()=>db.propose(k.publisher,stale),/definition_regression/);
  const restored=activate(change('restored','retired'));
  assert.notEqual(restored.plan_revision,b.plan_revision);
  const after=db.read(k.reader,now+180000);
  assert.deepEqual(after.checks.map(c=>c.quality),['expired','missing']);
  assert.equal(after.checks[0].evidenceId,old[0].evidenceId);
});

test('E033 actual UTC point budget is atomic, spans revisions, survives reboot and never charges duplicates',t=>{
  const dir=mkdtempSync(join(tmpdir(),'e033-test-')), fn=join(dir,'db.sqlite');
  let db=new PlatformRegistry(fn);
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})});
  const k=db.enroll({...policy,maxDailyPoints:1});
  const once=edit(change('base'),m=>m.definitions[0].interval_seconds=86400);
  const plan=activate(db,k,once);
  const data=batch(plan.plan_revision);
  data.events.pop();
  assert.equal(db.accept(k.collector,data,now).status,'stored');
  db.close();
  db=new PlatformRegistry(fn);
  assert.equal(statSync(fn).mode&0o777,0o600);
  assert.equal(readFileSync(fn).includes(k.publisher),false);
  assert.equal(db.accept(k.collector,data,now+1).status,'duplicate');
  const original=db.read(k.reader,now).checks[0];
  const next=edit(once,m=>m.revision='1.0.1');
  next.base_sha256=once.manifest_sha256;
  data.plan_revision=activate(db,k,next).plan_revision;
  data.events[0].sample.observed_at+=500;
  assert.throws(()=>db.accept(k.collector,data,now+500),/write_limit/);
  assert.deepEqual(db.read(k.reader,now+500).checks[0],original);
  assert.equal(db.accept(k.collector,data,now+86400000).status,'stored');
  assert.throws(()=>db.accept(k.collector,{...data,sequence:2},now),/clock_regression/);
});

test('E033 scoped explanation excludes labels and counters, references failures and falls back on expiry',t=>{
  const {db,k,activate}=setup(t);
  const active=activate(change());
  assert.throws(()=>db.read(k.analyst),/role_denied/);
  assert.throws(()=>db.explain(k.reader),/role_denied/);
  assert.equal(db.explain(k.analyst,now).coverage.missing,2);
  db.accept(k.collector,batch(active.plan_revision),now);
  const result=db.explain(k.analyst,now);
  assert.equal(result.modelCalls,0);
  assert.equal(result.health,'unknown');
  assert.deepEqual(result.findings.map(f=>f.code),['incomplete_task','unknown_outcomes','failed_outcomes']);
  assert.doesNotMatch(JSON.stringify(result),/vite-ai|notice_send|approval-notice|counts|sent/);
  assert.equal(result.findings[1].evidenceId,db.read(k.reader,now).checks[1].evidenceId);
  assert.deepEqual(db.explain(k.analyst,now+3600000).findings.map(f=>f.code),['expired','expired']);
  db.revoke('lab','analyst');
  assert.throws(()=>db.explain(k.analyst,now),/unauthorized/);
});

// The default suite exercises the same HTTP handler without binding a port.
// The separate platform:check command also runs this workflow over a real socket.
function inProcess(server) {
  return (path,{method,body,headers})=>new Promise((resolve,reject)=>{
    const h={host:'127.0.0.1:19000',...headers};
    if (body!==undefined) h['content-length']=String(Buffer.byteLength(body));
    const headersDistinct=Object.fromEntries(Object.entries(h).map(([key,val])=>[key,[val]]));
    const req=Object.assign(Readable.from(body===undefined?[]:[Buffer.from(body)]),{
      method,url:path,headers:h,headersDistinct,socket:{remoteAddress:'127.0.0.1',localPort:19000}
    });
    let status,outputHeaders;
    server.emit('request',req,{
      writeHead(code,fields){status=code;outputHeaders=new Headers(fields);},
      end(json){
        try {resolve(new Response(json,{status,headers:outputHeaders}));} catch(error) {reject(error);}
      }
    });
  });
}
async function verifyHttp(k,request) {
    const send=async(path,token,status=200,body,headers={})=>{
      const r=await request(path,{method:body===undefined?'GET':'POST',
        headers:{authorization:'Bearer '+token,'content-type':'application/json',...headers},
        body:typeof body==='string'?body:JSON.stringify(body)});
      const value=await r.json();
      assert.equal(r.status,status,JSON.stringify(value));
      assert.equal(r.headers.get('cache-control'),'no-store');
      return value;
    };
    const proposal=change(), id='/v2/changes/'+proposal.manifest_sha256;
    await send('/v2/changes',k.publisher,400,'{"format":1,"format":1}');
    await send('/v2/changes',k.publisher,400,proposal,{cookie:'invalid'});
    await send('/v2/plans/active',k.collector,400,undefined,{origin:'null'});
    await send('/v2/plans/active',k.collector,409);
    const pulse=await send('/v2/self-check',k.reader);
    assert.equal(pulse.subject,'mily-platform');
    assert.equal(pulse.businessHealth,'unknown');
    await send('/v2/self-check',k.publisher,403);
    await send('/v2/changes',k.analyst,403,proposal);
    await send('/v2/metrics','f'.repeat(64),401);
    await send('/v2/metrics?environment=other',k.reader,404);
    const pending=await send('/v2/changes',k.publisher,200,proposal);
    assert.deepEqual(await send(id,k.publisher),pending);
    assert.deepEqual((await send(id+'/review',k.reviewer)).receipt,pending);
    const approved=await send(id+'/approve',k.reviewer,200,'');
    assert.deepEqual(await send('/v2/plans/active',k.collector),approved);
    const data=batch(approved.plan_revision);
    const route='/collector/v2/batches';
    await send(route,k.collector,413,' '.repeat(8193));
    await send(route,k.collector,409,{...data,plan_revision:'f'.repeat(64)});
    matchBatchReceipt(data,await send(route,k.collector,200,data));
    assert.equal((await send(route,k.collector,200,data)).status,'duplicate');
    assert.equal((await send('/v2/metrics',k.reader)).coverage.expected,2);
    await send('/v2/dashboard',k.collector,403);
    const page=await request('/v2/dashboard',{method:'GET',headers:{authorization:'Bearer '+k.reader}});
    assert.equal(page.status,200);
    assert.equal(page.headers.get('cache-control'),'no-store');
    assert.match(page.headers.get('content-security-policy'),/default-src 'none'/);
    const html=await page.text();
    assert.match(html,/审批通知实际投递率/);
    assert(!html.includes(k.reader));
    assert.equal((await send('/v2/reception',k.reader)).utcPoints.used,2);
    await send('/v2/reception',k.collector,403);
    assert.equal((await send('/v2/insights',k.analyst)).mode,'local_rules');
}

test('E033 HTTP changes, decisions, ingestion, reads and strict failure responses',async t=>{
  const {db,k}=setup(t);
  await verifyHttp(k,inProcess(createLabServer(db)));
});

if (process.argv.includes('--with-loopback')) {
  test('E033 additional live TCP loopback interoperability',async t=>{
    const {db,k}=setup(t);
    const server=await openLab(db);
    try { await verifyHttp(k,(path,init)=>fetch(server.origin+path,init)); }
    finally { await server.close(); }
  });
}

test('E033 a process lost after commit cannot double-charge a retry or invent a new receipt',async t=>{
  const {spawnSync}=await import('node:child_process');
  const dir=mkdtempSync(join(tmpdir(),'e033-crash-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'test.sqlite');
  let db=new PlatformRegistry(file);
  const k=db.enroll(policy);
  const active=activate(db,k,change());
  const data=batch(active.plan_revision);
  db.close();
  // The synthetic child receives only its collector grant via stdin. Simulate a lost reply.
  const child=spawnSync(process.execPath,['--input-type=module','-e',`
    import {readFileSync} from 'node:fs';
    import {PlatformRegistry} from './p0/platform/registry.mjs';
    const {file,token,data,now}=JSON.parse(readFileSync(0,'utf8'));
    const receiver=new PlatformRegistry(file);
    if(receiver.accept(token,data,now).status==='stored') process.kill(process.pid,'SIGKILL');
  `],{input:JSON.stringify({file,token:k.collector,data,now}),timeout:10000});
  assert.equal(child.signal,'SIGKILL');
  db=new PlatformRegistry(file);
  try {
    const ack=db.accept(k.collector,data,now+60000);
    assert.equal(ack.status,'duplicate');
    matchBatchReceipt(data,ack);
    assert.equal(db.read(k.reader,now+60000).checks[0].receivedAt,now);
    const {DatabaseSync}=await import('node:sqlite');
    const audit=new DatabaseSync(file,{readOnly:true});
    try {assert.equal(audit.prepare('SELECT points FROM e033_usage').get().points,2);}
    finally {audit.close();}
  } finally {db.close();}
});

test('E033 reception distinguishes a new plan, late first evidence, replays, and a recent delivery of old data',t=>{
  const {db,k,activate}=setup(t);
  const plan=activate(change());
  const initial=db.reception(k.reader), start=initial.activatedAt;
  assert.equal(initial.lastStoredAt,null);
  assert.deepEqual(initial.series.map(s=>s.state),['awaiting_first','awaiting_first']);
  assert.deepEqual(db.reception(k.reader,start+180000).series.map(s=>s.state),['overdue','awaiting_first']);
  assert.deepEqual(db.reception(k.reader,start+2700000).series.map(s=>s.state),['overdue','overdue']);
  const body=batch(plan.plan_revision);
  const time=Math.max(now+3000000,start+3000000);
  db.accept(k.collector,body,time);
  db.accept(k.collector,body,time+1000);
  const late=db.reception(k.reader,time+1500);
  assert.equal(late.lastStoredAt,time);
  assert.deepEqual(late.blockers,['expired_evidence']);
  assert.deepEqual(late.utcPoints,{used:2,remaining:1998,limit:2000});
  assert.equal(late.health,'unknown');
  db.accept(k.collector,{...body,sequence:2},time+2000);
  const stillOld=db.reception(k.reader,time+2100);
  assert.equal(stillOld.lastStoredAt,time+2000);
  assert.equal(stillOld.series[0].receivedAt,time);
  assert.equal(stillOld.series[0].state,'expired');
  activate(change('changed','manifest'));
  const next=db.reception(k.reader,time+2200);
  assert.equal(next.lastStoredAt,null);
  assert.equal(next.utcPoints.used,4);
  assert.equal(next.series[0].state,'expired');
  db.revoke('lab','collector');
  assert.equal(db.reception(k.reader,time+2300).registration,'revoked');
  assert.throws(()=>db.explain(k.analyst,time+2300),/grant_revoked/);
});

test('E033 reception does not let a different installation read usage, activity or retained evidence',t=>{
  const {db,k,activate:here}=setup(t);
  const active=here(change());
  const elsewhere=db.enroll({...policy,environment:'qa',installationId:'qa'});
  activate(db,elsewhere,{...change(),environment:'qa'});
  const time=Date.now();
  db.accept(k.collector,batch(active.plan_revision),time);
  const isolated=db.reception(elsewhere.reader,time);
  assert.equal(isolated.utcPoints.used,0);
  assert.equal(isolated.lastStoredAt,null);
  assert.equal(isolated.series.every(s=>s.evidenceId===null),true);
  assert.equal(db.reception(k.reader,time).utcPoints.used,2);
  db.revoke('lab','reader');
  assert.throws(()=>db.reception(k.reader,time),/unauthorized/);
});

test('E036 v2 diagnostics keep an empty ratio unknown and separate activity from expiry',t=>{
  const {db,k,activate}=setup(t);
  const a=activate(change()),input=batch(a.plan_revision);
  const approval={...policy,resources:['approval-notice'],manifestSha256:a.manifest_sha256,
    planRevision:a.plan_revision,expiresAt:Date.now()+3600000};
  const read=when=>db.diagnostics(k.reader,when,approval);
  const at=Date.now();
  const [task,ratio]=input.events.map(e=>e.sample);
  task.observed_at=task.last_heartbeat_at=ratio.observed_at=ratio.window_end=at;
  ratio.window_start=at-900000;
  ratio.counts={sent:0,failed:0,unknown:0};
  db.accept(k.collector,input,at);
  const empty=read(at);
  assert.equal(empty.series[1].state,'no_samples');
  assert(!Object.hasOwn(empty.series[1],'value'));
  const delayed={...input,sequence:input.sequence+1,events:[structuredClone(input.events[0])]};
  delayed.events[0].sample.observed_at=delayed.events[0].sample.last_heartbeat_at=at-10000;
  db.accept(k.collector,delayed,at+181000);
  const after=read(at+181000);
  assert.equal(after.lastStoredAt,at+181000);
  assert.equal(after.series[0].observedAt,at);
  assert.equal(after.series[0].state,'expired');
  assert.equal(after.utcPoints.used,3);
  assert.equal(read(at+2700000).series[1].state,'expired');
});

test('E037 lab: an optional source needs an independent grant and can retire and return on a new revision',t=>{
  const addition={resource:'queue',template:'task.v1',alias:'queue_summary',minimumSeconds:300};
  const candidate=edit(change(),m=>{
    m.revision='1.2.0';
    m.resources.push({...m.resources[0],key:'queue'});
    m.definitions.push({...m.definitions[0],id:'queue_execution',resource:'queue',source_alias:'queue_summary',
      interval_seconds:300,sample:'queue.sample.json'});
  });
  candidate.samples.push({...candidate.samples[0],task_key:'queue'});
  candidate.base_sha256=change().manifest_sha256;
  const fixed=setup(t);
  const prior=fixed.activate(change());
  assert.throws(()=>fixed.db.propose(fixed.k.publisher,candidate),/resource_denied/);
  assert.deepEqual(fixed.db.status(fixed.k.collector),prior);
  const {db,k,activate}=setup(t,{sources:[...policy.sources,addition]});
  activate(change());
  const active=activate(candidate);
  const report=batch(active.plan_revision);
  report.events=[{...report.events[0],definition_id:'queue_execution',resource_key:'queue',sample:candidate.samples[2]}];
  assert.equal(db.accept(k.collector,report,now).status,'stored');
  assert.equal(db.read(k.reader,now).checks[2].resourceKey,'queue');
  const sunset=edit(change(),m=>m.revision='1.3.0');
  sunset.base_sha256=active.manifest_sha256;
  const retired=activate(sunset);
  assert.equal(db.read(k.reader,now).checks.length,2);
  assert.throws(()=>db.accept(k.collector,report,now),/plan_mismatch/);
  const restore=edit(candidate,m=>m.revision='1.4.0');
  restore.base_sha256=retired.manifest_sha256;
  assert.notEqual(activate(restore).plan_revision,active.plan_revision);
  assert.equal(db.read(k.reader,now).checks[2].quality,'missing');
  assert.equal(db.reception(k.reader,now).utcPoints.used,1);
});
