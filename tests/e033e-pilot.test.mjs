import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Readable} from 'node:stream';
import {pilotRoutes} from '../p0/platform/pilot.mjs';
import {PlatformRegistry} from '../p0/platform/registry.mjs';
import {createProposal} from '../tools/monitoring-kit/exchange.mjs';

const origin='https://localhost:8447';
const scope={businessId:'vite-ai',environment:'test',installationId:'trial'};
const active='/v2/plans/active',upload='/collector/v2/batches';
const view='/monitor/api/businesses/vite-ai/test/resources';
function setup(t) {
  const db=new PlatformRegistry(':memory:');
  t.after(()=>db.close());
  const enroll=s=>db.enroll({...s,ttlMs:180000,maxDailyPoints:2000,maxSeries:8,
    sources:[{resource:'approval-notice',alias:'approval_summary',template:'task.v1',minimumSeconds:60},
      {resource:'approval-notice',alias:'notification_windows',template:'ratio.v1',minimumSeconds:900}]});
  const keys=enroll(scope);
  const proposal=createProposal('test','-','docs/integration/examples/vite-ai.manifest.json');
  const pending=db.propose(keys.publisher,proposal);
  const plan=db.decide(keys.reviewer,pending.manifest_sha256,'approve');
  const batch=JSON.parse(readFileSync('docs/integration/wire/batch.json'));
  batch.plan_revision=plan.plan_revision;
  const bindings=[{...scope,reader:keys.reader,subject:'operator',resources:['approval-notice']}];
  let now=0;
  const cfg={registry:db,origin,scope,bindings,clock:()=>now};
  const handler=pilotRoutes(cfg);
  async function call(url,{key=keys.collector,body,headers={},remote='127.0.0.1',parts,route=handler}={}) {
    const raw=body===undefined?null:Buffer.from(typeof body==='string'?body:JSON.stringify(body));
    const h={host:'localhost:8447',...(key?{authorization:'Bearer '+key}:{}),
      ...(raw?{'content-length':String(raw.length),'content-type':'application/json'}:{}),...headers};
    const req=Object.assign(Readable.from(parts??(raw?[raw]:[])),{url,method:raw?'POST':'GET',
      socket:{encrypted:true,remoteAddress:remote},headers:h,
      headersDistinct:Object.fromEntries(Object.entries(h).map(([k,v])=>[k,[v]]))});
    const res={headers:{},setHeader(k,v){this.headers[k]=v;},
      writeHead(status,h){this.status=status;Object.assign(this.headers,h);},end(data){this.value=JSON.parse(data);}};
    await route(req,res,()=>{res.fallback=true;});
    return res;
  }
  return {call,batch,keys,db,cfg,enroll,advance:ms=>{now+=ms;}};
}

test('v2 pilot refuses production, wrong installation, non-loopback and management credentials',async t=>{
  const {cfg,call,enroll,keys}=setup(t);
  const production={...scope,installationId:'other',environment:'production'};
  const other=enroll(production);
  assert.throws(()=>pilotRoutes({...cfg,scope:production,bindings:[{...cfg.bindings[0],...production}]}),/invalid_pilot_binding/);
  assert.throws(()=>pilotRoutes({...cfg,bindings:[{...cfg.bindings[0],installationId:'other'}]}),/invalid_pilot_binding/);
  assert.equal((await call(active,{key:other.collector})).status,403);
  assert.equal((await call(active,{remote:'192.0.2.1'})).status,403);
  assert.equal((await call(active,{headers:{host:'localhost:8448'}})).status,421);
  for(const key of [keys.publisher,keys.reviewer,keys.reader,keys.analyst])
    assert.equal((await call(active,{key})).status,403);
  assert.equal((await call(active,{headers:{origin}})).status,403);
  assert.equal((await call(view,{key:null,headers:{'sec-fetch-site':'same-origin','x-mily-request':'monitor'}})).status,401);
  for(const url of ['/v2/changes','/v2/metrics','/v2/dashboard','/v2/insights',upload+'?x=1','/collector/v1/host'])
    assert.equal((await call(url)).fallback,true);
});

test('v2 pilot checks declared bytes, duplicate JSON keys and exact plan before storing',async t=>{
  const {call,batch,db,keys}=setup(t);
  for(const [body,status,headers] of [
    [' '.repeat(8193),413],['{"a":1,"a":2}',400],[batch,400,{'content-length':'2'}],
    [batch,403,{'transfer-encoding':'chunked'}],[batch,400,{'content-type':'text/plain'}],
    [{...batch,plan_revision:'0'.repeat(64)},409]
  ]) assert.equal((await call(upload,{body,headers})).status,status);
  assert.equal(db.read(keys.reader).checks.every(c=>c.receivedAt===null),true);
  const first=await call(upload,{body:batch});
  assert.equal(first.value.status,'stored');
  assert.equal(first.headers['cache-control'],'no-store');
  assert.equal((await call(upload,{body:batch})).value.status,'duplicate');
  batch.events[0].sample.backlog=1;
  batch.events[0].sample.oldest_pending_age_seconds=15;
  assert.equal((await call(upload,{body:batch})).status,409);
});

test('a slow body cannot consume two upload slots or commit after collector revocation',async t=>{
  const {call,batch,db,keys}=setup(t);
  let concurrent;
  async function* parts(){
    const raw=Buffer.from(JSON.stringify(batch));
    yield raw.subarray(0,1);
    concurrent=await call(upload,{body:batch});
    db.revoke(scope.installationId,'collector');
    yield raw.subarray(1);
  }
  const result=await call(upload,{body:batch,parts:parts()});
  assert.equal(concurrent.status,429);
  assert.equal(result.status,401);
  assert(db.read(keys.reader).checks.every(c=>c.receivedAt===null));
  assert.equal((await call(upload,{body:batch})).status,401);
});

test('v2 rate window is bounded, does not block v1 and clears after a minute',async t=>{
  const {call,advance}=setup(t);
  for(let n=0;n<60;n++) assert.equal((await call(active)).status,200);
  const limited=await call(active);
  assert.equal(limited.status,429);
  assert.equal(limited.headers['Retry-After'],'60');
  assert.equal((await call('/collector/v1/application')).fallback,true);
  advance(60000);
  assert.equal((await call(active)).status,200);
});

test('unexpected internal errors never disclose storage details at the HTTPS edge',async t=>{
  const {call,cfg}=setup(t);
  const route=pilotRoutes({...cfg,registry:{collectorPlan(){throw Error('sensitive_database_path');}}});
  const response=await call(active,{route});
  assert.equal(response.status,503);
  assert.deepEqual(response.value,{error:'monitor_unavailable'});
});
