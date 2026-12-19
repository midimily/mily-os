import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,realpathSync,renameSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {Readable} from 'node:stream';
import {IdentityStore} from '../p0/identity/store.mjs';
import {openResources,openDualResources} from '../p0/platform/runtime.mjs';
import {openActivation,verifyApproval} from '../p0/platform/activation.mjs';
import {pilotManifest,pilotScope} from '../p0/platform/production.mjs';
import {TrendStore,readTrends} from '../p0/platform/trends.mjs';
import {stagePilot} from '../deploy/e039/provision.mjs';
import {pair,issuer,sample} from '../scripts/release/e039/fixture.mjs';
import {createProposal,matchReceipt} from '../tools/monitoring-kit/exchange.mjs';
import {matchBatchReceipt} from '../tools/monitoring-kit/batch.mjs';

const origin='https://mily.midimily.com:8447',plan='/v2/plans/active',batch='/collector/v2/batches';
const url=env=>'/monitor/api/businesses/vite-ai/'+env+'/resources';
const production={businessId:'vite-ai',environment:'production'},sandbox={...production,environment:'test'};
const proposal=createProposal('production','-','docs/integration/e039/manifest.json');
async function fixture(t){
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'e039-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const p=await pair(dir);
  const identity=new IdentityStore(join(dir,'identity.sqlite'));
  const history=new TrendStore(join(dir,'trends.sqlite'));
  const businesses=[production,sandbox].map(s=>({id:s.businessId,name:'微搭AI',environment:s.environment}));
  const subjects=['operator','other'];
  identity.enroll({subjects,businesses,grants:subjects.flatMap(subject=>[production,sandbox].map(s=>({subject,...s})))});
  const [session,other]=subjects.map(id=>identity.redeem(identity.issue(id,id+':'+randomBytes(32).toString('base64'))).token);
  const options={origin,identity,history};
  const open=(pub=p.owner.pem)=>openDualResources(options,p.testKey,pub,dir);
  const f={...p,dir,history,options,open,session,other,api:open(),token:p.production.collector,
    revision:p.production.revision,file:join(p.destination,'activation.json')};
  t.after(()=>{f.api?.close();history.close();identity.close();});
  f.request=async (path,{token,body,user,parts}={})=>{
    const bytes=body&&Buffer.from(JSON.stringify(body));
    const h={host:new URL(origin).host,...(token?{authorization:'Bearer '+token}:{}),
      ...(bytes?{'content-type':'application/json','content-length':String(bytes.length)}:{}),
      ...(user?{cookie:'__Host-mily_monitor='+user,'x-mily-request':'monitor','sec-fetch-site':'same-origin'}:{})};
    const req=Object.assign(Readable.from(parts??(bytes?[bytes]:[])),{url:path,method:bytes?'POST':'GET',headers:h,
      socket:{encrypted:true,servername:'mily.midimily.com'},
      headersDistinct:Object.fromEntries(Object.entries(h).map(([k,v])=>[k,[v]]))});
    const res={setHeader(){},writeHead(n){this.status=n;},end(data){this.body=JSON.parse(data);}};
    await f.api.handle(req,res,()=>{res.status='fallback';});
    return res;
  };
  f.report=(scope=production,when=Date.now(),user=session)=>f.api.diagnostics(user,scope,when);
  f.trends=(scope,user=session)=>readTrends({store:identity,receiver:{activeId:()=>null},history,resources:f.api},
    user,scope,'1h');
  f.switch=async(action,grant)=>{
    f.api.close(); f.api=null;
    const dest=join(dir,'next');
    const result=await stagePilot({action,grant,pem:p.owner.pem,source:p.destination,destination:dest});
    renameSync(p.destination,join(dir,'old-'+result.generation));renameSync(dest,p.destination);
    f.api=open();
    return result;
  };
  return f;
}

test('E039 independent plans, same stream ID, no cross-scope requests or credential reuse',async t=>{
  const f=await fixture(t),token=f.token;
  const prod=(await f.request(plan,{token})).body;
  assert.equal(matchReceipt(proposal,prod).state,'active');
  assert.equal(prod.manifest_sha256,pilotManifest);
  assert.equal(prod.plan_revision,f.revision);
  const other=(await f.request(plan,{token:f.testToken})).body;
  assert.equal(other.environment,'test');
  assert.notEqual(other.plan_revision,f.revision);
  assert.equal((await f.request(plan,{token:f.production.grant.reader})).status,401);
  assert.equal((await f.request(plan,{user:f.session})).status,403);
  const body=sample(f.revision);
  assert.equal((await f.request(batch,{token:f.testToken,body})).status,409);
  assert.equal((await f.request(batch,{token,body:sample(f.testPlan)})).status,409);
  const lab=JSON.parse(readFileSync('docs/integration/wire/batch.json'));
  lab.plan_revision=f.revision;
  assert.equal((await f.request(batch,{token,body:lab})).status,400);
  assert.equal(f.report().utcPoints.used,0);
  lab.plan_revision=f.testPlan;
  assert.equal((await f.request(batch,{token:f.testToken,body:lab})).body.status,'stored');
  const stored=await f.request(batch,{token,body});
  matchBatchReceipt(body,stored.body);
  assert.equal(stored.body.status,'stored');
  assert.equal((await f.request(batch,{token,body})).body.status,'duplicate');
  assert.deepEqual(f.report().utcPoints,{used:1,limit:320,remaining:319});
  assert.equal(f.report(sandbox).utcPoints.used,2);
  assert.equal((await f.request('/collector/v1/host')).status,'fallback');
});

test('E039 resource reader, diagnostics, evidence expiry and trend isolation follow the server grant',async t=>{
  const f=await fixture(t),token=f.token,at=Date.now();
  const view=user=>f.request(url('production'),{user});
  assert.equal((await view(f.session)).body.checks[0].quality,'missing');
  assert.equal((await f.request(batch,{token,body:sample(f.revision,at)})).status,200);
  f.history.flush(Date.now());
  const valid=(await view(f.session)).body;
  assert.equal(valid.health,'unknown');
  assert.equal(valid.checks[0].quality,'partial');
  assert.equal(valid.checks[0].value.lastSuccessAt,null);
  assert.equal(valid.checks[0].value.backlog,2);
  assert.equal(f.report().plan.dailyPoints,288);
  assert.equal(f.report(production,at+900000).series[0].state,'expired');
  assert.equal((await view(f.other)).status,403);
  assert.equal(f.report(production,at,f.other),null);
  assert.equal(f.trends(production,f.other).groups.length,0);
  assert.equal(f.trends(production).groups[0].series[2].points.filter(Boolean)[0].value,2);
  assert(!JSON.stringify(f.trends(sandbox)).includes('wechat-execution'));
  assert(!JSON.stringify((await f.request(url('test'),{user:f.session})).body).includes('wechat_execution'));
  renameSync(f.file,f.file+'.held');
  assert.equal((await view(f.session)).status,403);
  assert.equal(f.trends(production).groups.length,0);
  assert.equal(f.report(),null);
  assert(f.report(sandbox));
});

test('E039 test-only entry, swapped issuers, wrong audience, tampering and expired signatures fail closed',async t=>{
  const f=await fixture(t),raw=f.production.grant;
  assert.throws(()=>verifyApproval(raw,f.owner.pem));
  assert.throws(()=>verifyApproval(raw,f.testKey,'production'));
  assert.throws(()=>openActivation(f.destination,f.owner.pem,()=>raw.approval.expiresAt,'production'));
  for(const patch of [{subject:'other'},{environment:'test'},{resources:['other']},{installationId:'other'},
    {planRevision:'0'.repeat(64)},{audience:'mily-os/resource-test/v1'}])
    assert.throws(()=>verifyApproval({...raw,approval:{...raw.approval,...patch}},f.owner.pem,'production'));
  for(const run of [()=>openResources(f.options,f.testKey,f.dir),()=>f.open(f.testKey),()=>f.open(issuer().pem)]){
    f.api.close();f.api=run();
    assert.equal((await f.request(plan,{token:f.token})).status,401);
    assert.equal(f.report(),null);
    assert(f.report(sandbox));
  }
});

test('E039 rotation preserves queue identity, quota and old evidence, revoke leaves test and v1 intact',async t=>{
  const f=await fixture(t),body=sample(f.revision);
  assert.equal((await f.request(batch,{token:f.token,body})).body.status,'stored');
  const next=f.owner.issue({revision:f.revision,now:Date.now()-1000});
  assert.equal((await f.switch('rotate',next.grant)).generation,2);
  assert.equal((await f.request(plan,{token:f.token})).status,401);
  assert.equal((await f.request(batch,{token:next.collector,body})).body.status,'duplicate');
  assert.equal(f.report().utcPoints.used,1);
  assert.equal(f.report().series[0].observedAt,body.events[0].sample.observed_at);
  assert.equal((await f.switch('revoke')).generation,3);
  assert.equal(f.report(),null);
  assert.equal((await f.request(plan,{token:next.collector})).status,401);
  assert.equal((await f.request(plan,{token:f.testToken})).status,200);
  assert.equal((await f.request('/collector/v1/application')).status,'fallback');
});

test('E039 rejects stale rotation and mismatched policy without touching current data',async t=>{
  const f=await fixture(t);
  const rotate=(grant,name)=>stagePilot({action:'rotate',source:f.destination,destination:join(f.dir,name),
    pem:f.owner.pem,grant});
  await assert.rejects(rotate(f.production.grant,'stale'));
  await assert.rejects(rotate(f.owner.issue().grant,'wrong-plan'));
  assert.equal((await f.request(plan,{token:f.token})).status,200);
  f.api.close();
  const db=new DatabaseSync(join(f.destination,'platform.sqlite'));
  db.exec("UPDATE e033_scopes SET policy=json_set(policy,'$.maxDailyPoints',50000)");
  db.close();
  f.api=f.open();
  assert.equal(f.report(),null);
  assert(f.report(sandbox));
});

test('E039 removing activation mid-upload cannot commit or add a trend',async t=>{
  const f=await fixture(t),body=sample(f.revision),raw=Buffer.from(JSON.stringify(body));
  async function* parts(){
    yield raw.subarray(0,15);
    renameSync(f.file,f.file+'.off');
    yield raw.subarray(15);
  }
  const result=await f.request(batch,{token:f.token,body,parts:parts()});
  assert.equal(result.status,403);
  renameSync(f.file+'.off',f.file);
  assert.equal(f.report().utcPoints.used,0);
  f.history.flush(Date.now());
  assert(!f.trends(production).groups[0].series[2].points.some(Boolean));
});

test('E039 a submitted task cannot masquerade as a published article or consume quota',async t=>{
  const f=await fixture(t),body=sample(f.revision),event=body.events[0];
  event.sample.last_success_at=event.sample.observed_at;
  const refused=await f.request(batch,{token:f.token,body});
  assert.equal(refused.status,400);
  assert.equal(refused.body.error,'unapproved_success');
  assert.equal(f.report().utcPoints.used,0);
  assert.equal(f.report().series[0].state,'awaiting_first');
  event.sample.last_success_at=null;
  assert.equal((await f.request(batch,{token:f.token,body})).body.status,'stored');
});

test('E039 one UTC day at five minute intervals, retry budget and rollback at point 321',async t=>{
  const f=await fixture(t),grant=f.production.grant;
  const file=join(f.destination,'platform.sqlite');
  const {PlatformRegistry}=await import('../p0/platform/registry.mjs');
  const registry=new PlatformRegistry(file);
  try {
    const day=86400000,start=(Math.floor(Date.now()/day)+1)*day;
    const report=at=>registry.diagnostics(grant.reader,at,grant.approval);
    const accept=(body,at)=>registry.accept(f.token,body,at,grant.approval);
    for(let i=0;i<288;i++){
      const at=start+i*300000,body=sample(f.revision,at,i+1);
      assert.equal(accept(body,at).status,'stored');
      if(i%20===0)assert.equal(accept(body,at+1000).status,'duplicate');
    }
    assert.deepEqual(report(start+day-1).utcPoints,{used:288,limit:320,remaining:32});
    const last=start+287*300000;
    for(let i=1;i<=32;i++)assert.equal(accept(sample(f.revision,last+i*1000,288+i),last+i*1000).status,'stored');
    const next=sample(f.revision,last+33000,321);
    assert.throws(()=>accept(next,last+33000),/write_limit/);
    const atLimit=report(start+day-1);
    assert.equal(atLimit.utcPoints.remaining,0);
    assert.equal(atLimit.series[0].observedAt,last+32000);
    assert.equal(accept(next,start+day).status,'stored');
    assert.equal(report(start+day).utcPoints.used,1);
    assert.equal(report(start+day+900000).series[0].state,'expired');
  } finally {registry.close();}
});

test('E039 offline v1.7 check matches exact receipt, rejects test scope, fake success and incorrect ACK',async t=>{
  const f=await fixture(t);
  const {spawnSync}=await import('node:child_process');
  const {writeFileSync}=await import('node:fs');
  const active=(await f.request(plan,{token:f.token})).body;
  const body=sample(f.revision);
  const ack=(await f.request(batch,{token:f.token,body})).body;
  function check(a,b,c){
    const files=[a,b,c].map((o,i)=>{
      const path=join(f.dir,i+'.json');
      writeFileSync(path,JSON.stringify(o));return path;
    });
    const result=spawnSync(process.execPath,['tools/monitoring-kit/pilot-cli.mjs','check',...files],{encoding:'utf8'});
    assert(!result.stdout.includes(f.token));
    return result;
  }
  const result=check(active,body,ack);
  assert.equal(result.status,0);
  const report=JSON.parse(result.stdout);
  assert.equal(report.batchReceipt,'matched');
  assert.equal(report.reported,false);
  assert.equal(report.productionReady,false);
  assert.equal(check({...active,environment:'test'},body,ack).status,1);
  assert.equal(check(active,body,{...ack,sequence:9}).status,1);
  body.events[0].sample.last_success_at=body.events[0].sample.observed_at;
  assert.equal(check(active,body,ack).status,1);
});

test('E039 test absent cannot authorize production and cannot redirect either installation to v1',async t=>{
  const f=await fixture(t);
  f.api.close();
  renameSync(join(f.dir,'resources'),join(f.dir,'test-offline'));
  f.api=f.open();
  assert.equal(openResources(f.options,f.testKey,f.dir),null);
  assert.equal((await f.request(plan,{token:f.testToken})).status,401);
  assert.equal(f.report(sandbox),null);
  assert.equal((await f.request(plan,{token:f.token})).body.environment,'production');
  const body=sample(f.revision);
  assert.equal((await f.request(batch,{token:f.testToken,body})).status,401);
  assert.equal((await f.request(batch,{token:f.token,body})).body.status,'stored');
  assert.equal(f.report().utcPoints.used,1);
  f.api.close();
  renameSync(f.file,f.file+'.disabled');
  f.api=f.open();
  assert.equal(f.api,null);
});
