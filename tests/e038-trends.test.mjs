import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {HostReceiver} from '../p0/collector/receiver.mjs';
import {PlatformRegistry} from '../p0/platform/registry.mjs';
import {createProposal} from '../tools/monitoring-kit/exchange.mjs';
import {TrendStore,readTrends} from '../p0/platform/trends.mjs';
import {policy} from '../deploy/e034/policy.mjs';

const m=60000,h=60*m,day=24*h,M=1024*1024,now=Date.UTC(2026,11,18,11,50);
const scope={businessId:'vite-ai',environment:'production'};
const installation={id:'main',business:'vite-ai',environment:'production'};
const wire=name=>JSON.parse(readFileSync('docs/integration/wire/'+name+'.json'));
function folder(t) {
  const dir=mkdtempSync(join(tmpdir(),'mily-trends-'));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  return dir;
}
function fixture(t) {
  const dir=folder(t),file=join(dir,'trends.sqlite');
  let space=1024*M;
  const store=new TrendStore(file,()=>space);
  t.after(()=>store.close());
  const add=(at,cpu,received=now)=>store.v1(installation,false,{observed_at:at,values:{cpu}},received);
  const cpu=(window='1h',time=now,b=scope,id='main')=>store.read(b,id,null,window,time).groups[0].series[0].points;
  return {dir,file,store,add,cpu,space:n=>space=n*M};
}
test('E038 observation buckets keep true zeros, extrema, gaps, original order and business boundaries',t=>{
  const f=fixture(t);
  f.add(now,0);f.add(now-2*m+1,.7);f.add(now-2*m,.91);f.add(now+5001,.5);f.add(now-m,null);
  f.store.flush(now);
  assert.deepEqual(f.cpu().slice(-3),[{min:.7,max:.91,count:2,value:.7},null,{min:0,max:0,count:1,value:0}]);
  assert.equal(f.cpu('24h').length,96);
  assert.deepEqual(f.cpu('24h').at(-1),{min:0,max:.91,count:3,value:0});
  assert.equal(f.cpu('7d').length,168);
  assert.deepEqual(f.cpu('7d').at(-1),f.cpu('24h').at(-1));
  for(const alt of [{...scope,environment:'test'},{...scope,businessId:'hidden'}])
    assert(!f.cpu('1h',now,alt).some(Boolean));
  assert(!f.cpu('1h',now,scope,'other').some(Boolean));
  assert.throws(()=>f.cpu('30d'),/invalid_range/);
  assert.equal(statSync(f.file).mode&0o777,0o600);
});
test('E038 receipt deduplication and history store failure never alter v1 acceptance',t=>{
  const f=fixture(t);
  let fail=false;
  const r=new HostReceiver(join(f.dir,'receiver.sqlite'),(...args)=>{
    if(fail)throw Error('trend_failure');
    f.store.v1(...args);
  });
  t.after(()=>r.close());
  const token=r.provision({id:installation.id,...scope,ttlMs:180000});
  const s={...wire('host'),observed_at:now};
  assert.equal(r.accept(token,s,now).status,'stored');
  assert.equal(r.accept(token,s,now).status,'duplicate');
  assert.throws(()=>r.accept(token,{...s,observed_at:now+1},now));
  fail=true;
  assert.equal(r.accept(token,{...s,sequence:2},now).status,'stored');
  assert.equal(r.arrivals(scope).host.rows,2);
  f.store.flush(now);
  assert.equal(f.cpu().at(-1).count,1);
  r.revoke('main');
  assert.equal(r.activeId(scope),null);
});
test('E038 task timestamps survive gaps without becoming current successes and unknown probes remain absent',t=>{
  const {store}=fixture(t),s=wire('application');
  s.observed_at=now;
  s.values.task.observed_at=now-2*m;
  s.values.task.last_success_at=now-h;
  store.v1(installation,true,s,now);
  s.values.task.last_success_at=null;
  s.values.task.observed_at=now;
  s.values.live.state='fail';
  store.v1(installation,true,s,now);
  store.flush(now);
  const [,svc,task]=store.read(scope,'main',null,'1h',now).groups;
  assert.equal(svc.series[2].points.at(-1),null);
  assert.deepEqual(svc.series[1].points.at(-1),{min:0,max:1,count:2,value:0});
  assert.equal(task.series[1].points.at(-3).value,now-h);
  assert.equal(task.series[1].points.at(-1),null);
  assert.equal(task.series[2].points.at(-1).value,0);
  assert.equal(store.read(scope,'main',null,'7d',now).groups[2].series[1].points.at(-1).value,now-h);
});
function resources(t,maxDailyPoints=2000) {
  const {store}=fixture(t);
  const registry=new PlatformRegistry(':memory:');
  t.after(()=>registry.close());
  const keys=registry.enroll({...policy,maxDailyPoints});
  const q=createProposal('test','-','docs/integration/examples/vite-ai.manifest.json');
  const proposal=registry.propose(keys.publisher,q);
  const {plan_revision}=registry.decide(keys.reviewer,proposal.manifest_sha256,'approve');
  const x={...policy,planRevision:plan_revision,series:[{name:'ratio',resourceKey:'approval-notice',
    definitionId:'notice_send',template:'ratio.v1',dimensions:{}}]};
  const get=(overrides={})=>store.read(policy,null,{...x,...overrides},'7d',now).groups[0].series[0].points.at(-1);
  function send(sequence,end,observed,sent,failed,unknown) {
    const b=wire('batch');
    b.plan_revision=plan_revision;
    b.sequence=sequence;
    b.events.shift();
    Object.assign(b.events[0].sample,{window_start:end-15*m,window_end:end,observed_at:observed,counts:{sent,failed,unknown}});
    return registry.accept(keys.collector,b,now,undefined,(...args)=>store.v2(policy,...args));
  }
  return {send,get,store};
}
test('E038 ratios are weighted by counts and corrections replace the same window across flushes',t=>{
  const {send,get,store}=resources(t);
  send(1,now-30*m,now-30*m,0,0,0);
  store.flush(now);
  assert.equal(get().value,null);
  send(2,now-15*m,now-15*m,1,1,0);
  send(3,now,now,9,0,1);
  store.flush(now);
  assert.equal(get().value,10/12);
  send(4,now,now+1,8,1,1);
  assert.equal(send(4,now,now+1,8,1,1).status,'duplicate');
  send(5,now-15*m,now-1,100,0,0);
  send(6,now+15*m,now+15*m,100,0,0);
  store.flush(now);
  assert.deepEqual(get(),{count:3,success:'9',total:'12',unknown:'1',value:.75});
  assert.equal(get({planRevision:'a'.repeat(64)}),null);
  assert.equal(get({installationId:'elsewhere'}),null);
});
test('E038 rejected v2 write budget cannot leave phantom trend data',t=>{
  const {send,get,store}=resources(t,1536);
  // Advance the real quota until the next charge rolls back, without inserting a second window.
  for(let i=1;i<=1536;i++)send(i,now-15*m,now-15*m,1,0,0);
  assert.throws(()=>send(1537,now,now,0,10,0),/write_limit/);
  store.flush(now);
  assert.equal(get().total,'1');
});
test('E038 unknown plans and changed identities cannot read another scope or retain a revoked snapshot',t=>{
  const {store}=fixture(t);
  const until=Date.now()+60000;
  const identity={beginBusinessMonitoringRead:()=>({business:{id:scope.businessId,environment:scope.environment}}),
    describeSession:()=>({expiresAt:until/1000}),finishBusinessMonitoringRead:()=>{}};
  const receiver={activeId:()=>null};
  const args={store:identity,history:store,receiver};
  const view=readTrends(args,'session',scope,'1h');
  assert.equal(view.groups.length,0);
  assert.equal(view.health,'unknown');
  assert(!JSON.stringify(view).includes('memory'));
  let reads=0;
  args.resources={historyAccess:()=>++reads===1?{series:[],planRevision:'one',authorizationExpiresAt:until}:null};
  assert.throws(()=>readTrends(args,'session',scope,'1h'),/access_changed/);
  identity.finishBusinessMonitoringRead=()=>{throw Error('revoked');};
  assert.throws(()=>readTrends(args,'session',scope,'1h'),/revoked/);
});
test('E038 bounded retention, pressure eviction, emergency pause and recovery do not touch credentials',t=>{
  const f=fixture(t);
  const original=join(f.dir,'identity.sqlite');
  writeFileSync(original,'untouched');
  f.add(now-59*m,.2);
  f.add(now-2*day,.5);
  f.add(now-8*day,.1);
  f.store.flush(now);
  assert.equal(f.cpu('7d').filter(Boolean).length,2);
  f.store.flush(now+day,{});
  assert.equal(f.cpu('1h',now+day).filter(Boolean).length,0);
  assert.equal(f.cpu('7d',now+day).filter(Boolean).length,2);
  f.space(450);
  f.add(now+day,.7,now+day);
  f.store.flush(now+day);
  assert.equal(f.cpu('7d',now+day).filter(Boolean).length,1);
  f.space(120);
  f.add(now+day,.6,now+day);
  assert.throws(()=>f.store.flush(now+day),/disk_reserve/);
  f.space(1024);
  f.store.flush(now+day,{});
  const db=new DatabaseSync(f.file,{readOnly:true});
  t.after(()=>db.close());
  const counts=db.prepare('SELECT * FROM counters').get();
  assert(counts.expired>0&&counts.evicted>0&&counts.lost===1);
  assert.equal(readFileSync(original,'utf8'),'untouched');
});
test('E038 pending memory queue and disk have finite limits, unexpected links refused',t=>{
  const f=fixture(t);
  for(let i=0;i<300;i++)f.add(now,.3);
  assert.equal(f.store.lost,172);
  f.store.flush(now);
  assert.equal(f.cpu().at(-1).count,128);
  const link=join(f.dir,'unexpected');
  symlinkSync(f.file,link);
  assert.throws(()=>new TrendStore(link),/invalid_history/);
  assert.throws(()=>new TrendStore(join(f.dir,'new.sqlite'),()=>120*M),/history_space/);
});
