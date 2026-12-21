import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync,symlinkSync,chmodSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {jointState,latestReceipt} from '../scripts/release/e045/admission.mjs';
import {assessSource,readSource,version} from '../scripts/release/e046/source.mjs';
import {release,review} from '../scripts/release/e046/review.mjs';
import {page} from '../scripts/release/e046/page.mjs';

const now=1797829707698,at=now-10000;
const scope='vite-ai/production';
function sender(){
  const group={timeouts:0,acquireFailures:0,saturated:0,unclassified:0,missingMinutes:0};
  return {format:2,tool:version,target:'A',decision:'hold',observedMs:at,pressure:null,
    storage:{availableMiB:2200,inodeFreePercent:20,ioFullAvg10:0.7,ioPeakAvg10:0.7,rechecks:[],reasons:[],stoppedAt:null},
    product:{stable:true,gate:'configured_on',restarts:0,coversWindow:true},
    database:{state:'observed',columns:true,index:true,primary:true,heartbeat:'recent',ageSeconds:15,
      account:'present',single:true,leastPrivilege:true},
    writers:{units:['idle','absent','active','idle'],v17Mode:'test',confirmed:false,e039Lock:false,shadowLock:false,matched:true},
    v1:{observedMs:at-2000,ageSeconds:10,lastThree:true,dualStored:true,live:'pass'},
    traffic:{state:'ok',windows:Array.from({length:9},()=>({n:20,errors:0,p95ms:12})),
      overall:{n:180,errors:0,p95ms:12},anomalies:{}},
    pool:{before:{...group},start:{...group},recent:{...group}}};
}

function field(){
  const since=at-90000000;
  const pair=f=>Object.fromEntries(['host','application'].map(k=>[k,f()]));
  const common={release,scope,observedAt:at};
  const rotation=pair(()=>({archived:true,retired:720,at:at-100000}));
  const streams=pair(()=>({rows:3000,ageSeconds:5,rowsToThreshold:600}));
  const channels=pair(()=>({matchesFloor:true,files:4,verifiedRows:1440,latestFileMs:at-101000}));
  const archives={...common,serviceStartedAtMs:since,channels,currentRun:rotation,
    signedToolLog:'observed',journal:{archived:2,discarded:0}};
  const window={samples:1440,missingMinutes:0,pressureSamples:0,processChanges:0,recentHostSamples:1440,recentApplicationSamples:1440};
  const MiB=Object.fromEntries('memory swap available free webRss receiver history'.split(' ').map(k=>[k,{min:1,max:3,last:2,delta:1}]));
  const b={...common,format:1,serviceStartedAtMs:since,serviceMinutes:1500,restarts:0,availableMiB:12000,
    streams,productionV2:false,pilot:{state:'absent'},test:{revision:'1.2.0',series:4,state:'configured',route:true,expiresAt:now+86400000},
    rotations:{currentRun:structuredClone(rotation),withoutArchive:0},gaps:[],evidence:'observed',operating:{state:'recent',ageSeconds:5,
      day:'observed',arrivalGaps:{resolution:'committed_arrivals',host:null,application:null},reasons:[],minutes:1440,
      maxGapMs:61000,window60m:{...window,samples:59,missingMinutes:1,recentHostSamples:59,recentApplicationSamples:59},
      window24h:window,pressureEvictions:0,lostHistoryGroups:0,MiB}};
  const joint={...common,minutes:1500,retentionTimer:'active',reported:false,decision:'hold',testScope:'vite-ai/test',
    testRevision:'1.2.0',testReadback:'verified',grantIssued:false,productionPlan:'absent',issues:[],longRunGaps:[],
    streams:Object.fromEntries(Object.keys(streams).map(k=>[k,{...streams[k],files:4,verifiedRows:1440,matchesFloor:true,currentRunRotation:true}]))};
  const sealed={format:1,release,scope,transaction:'a'.repeat(32),inventory:'b'.repeat(64),pin:'c'.repeat(64),
    archives:6,backupAtMs:since-2000,pending:false,lastReceived:pair(()=>({sequence:100,receivedAt:since-6000})),
    databases:['identity.sqlite','monitoring.sqlite','receiver.sqlite','trends.sqlite','resources/platform.sqlite']};
  return {b,joint,archives,sealed,cold:{witness:structuredClone(sealed),observedAt:at-1000,
    isolated:true,cutover:false,ledger:'matched_at_check'}};
}
const assess=(f=field(),x=sender(),when=now)=>review(assessSource(x,when),f,[],when);

test('complete observations still require bilateral review and prove neither impact nor health',()=>{
  const r=assess();
  assert.deepEqual(r.trialGaps,[]);
  assert.deepEqual(r.steadyGaps,[]);
  assert(r.paired&&r.receiver.restored&&r.receiver.day);
  assert.equal(r.receiver.test,'verified');
  assert.equal(r.decision,'hold');
  assert(!r.grantIssued&&!r.performanceProven&&r.productionHealth==='unknown');
  assert(r.manual.includes('bilateral_approval'));
  assert(!JSON.stringify(r).includes('a'.repeat(32)));
  assert(!page(r).match(/(?:<script|https?:|<form|<button)/i));
});

test('no unverified or secret-bearing fields cross the A boundary',()=>{
  for(const mutate of [x=>x.tool='v1',x=>x.format=1,x=>x.decision='ok',x=>x.target='B',x=>x.token='x',
    x=>x.database.extra='y',x=>x.database.ageSeconds=900,x=>x.v1.observedMs=at+1,
    x=>x.storage.reasons.push('io_full_high'),x=>x.storage.inodeFreePercent=4,
    x=>x.traffic.overall.n++,x=>x.traffic.anomalies.url=3,x=>x.traffic.windows[0].n=true,
    x=>x.pool.recent.saturated=1,x=>x.writers.units[0]='other']){
    const x=sender();mutate(x);assert.throws(()=>assessSource(x,now));
  }
});

test('guard retains stop stage and only bounded I/O rechecks, cannot infer DB failure',()=>{
  const x=sender();
  x.pressure='storage';
  x.product=x.traffic=x.v1=x.writers=null;
  x.pool={before:null,start:null,recent:null};
  x.database={state:'pressure',columns:null,primary:null,index:null,heartbeat:'unknown',ageSeconds:null,
    account:'unknown',single:null,leastPrivilege:null};
  Object.assign(x.storage,{stoppedAt:'product',ioFullAvg10:1,ioPeakAvg10:1.8,reasons:['io_full_high'],
    rechecks:[{stage:'product',before:1.8,after:1.2},{stage:'product',before:1.2,after:1}]});
  const r=assessSource(x,now);
  assert(r.issues.includes('pressure')&&r.issues.includes('schema')&&r.issues.includes('traffic_missing'));
  assert.equal(r.disk.waits,2);
  x.storage.rechecks.pop();
  assert.throws(()=>assessSource(x,now));
  x.storage.availableMiB=512;
  x.storage.reasons.unshift('space_low');
  assert.equal(assessSource(x,now).disk.space,512);
});

test('low traffic, nonexclusive writers, stale v1, unknown grants and partial pools block review',()=>{
  for(const [issue,mutate] of [
    ['traffic_insufficient',x=>{x.traffic.windows[0]={n:0,errors:0,p95ms:null};x.traffic.overall.n=160;}],
    ['http_5xx',x=>x.traffic.overall.errors=x.traffic.windows[0].errors=1],
    ['traffic_review',x=>x.traffic.anomalies.unattributed_5xx=1],
    ['pool_signals',x=>x.pool.recent.timeouts=1],['pool_incomplete',x=>x.pool.before=null],
    ['writers',x=>x.writers.v17Mode='shadow'],['writers',x=>x.writers.matched=null],
    ['writers',x=>x.writers.e039Lock=true],['worker',x=>x.database.ageSeconds=890],
    ['account_absent',x=>x.database.account='absent'],['permissions',x=>x.database.leastPrivilege=null],
    ['schema',x=>x.database.index=null],['product_window',x=>x.product.restarts=1],
    ['v1_receipts',x=>x.v1.ageSeconds=168],['v1_receipts',x=>x.v1.lastThree=false]]){
    const x=sender();mutate(x);assert(assessSource(x,now).issues.includes(issue),issue);
  }
});

test('stale, future and wrong-scope GETs cannot be reused',()=>{
  assert.equal(jointState(release,field(),at+180000),'historical');
  assert.equal(jointState(release,field(),at-1),'clock_error');
  for(const mutate of [f=>f.joint.testScope=scope,f=>f.joint.observedAt--,f=>f.b.test.series=3,
    f=>f.joint.reported=true,f=>f.joint.streams.host.rows++,f=>f.archives.serviceStartedAtMs--,
    f=>f.joint.testReadback='probe_unconfirmed',f=>f.b.test.expiresAt=now,f=>f.b.productionV2=true]){
    const f=field();mutate(f);assert(assess(f).trialGaps.includes('test_readback'));
  }
  const x=sender();x.observedMs=now+1;
  assert(!assess(field(),x).paired);
  const stale=assess(field(),sender(),at+180000);
  assert(!stale.paired&&stale.trialGaps.includes('source_refresh'));
});

test('a day short is distinct from immediate safety issues, and cannot clear steady gates',()=>{
  const f=field();
  f.b.operating.day='incomplete';
  f.b.gaps=f.joint.longRunGaps=['day_incomplete'];
  const r=assess(f);
  assert(!r.receiver.day&&r.steadyGaps.includes('day_or_resources'));
  assert.deepEqual(r.trialGaps,[]);
  f.b.gaps.push('arrival_gap_host');
  assert(assess(f).trialGaps.includes('receiver_review'));
  const missing=review({at:null,issues:['source_missing']},{},[],now);
  assert(!missing.paired&&missing.trialGaps.includes('missing_receiver_observation'));
});

test('cold witness, retention, channel match, stable process and first enrollment are independent',()=>{
  for(const [issue,mutate] of [
    ['cold_recheck',f=>f.sealed.pin='d'.repeat(64)],['cold_recheck',f=>f.cold.cutover=true],
    ['cold_recheck',f=>f.cold.witness.pending=f.sealed.pending=true],
    ['cold_recheck',f=>f.cold.witness.lastReceived.host.receivedAt=f.sealed.lastReceived.host.receivedAt=now],
    ['joint_incomplete',f=>f.joint.retentionTimer='inactive'],['host_rotation',f=>f.archives.currentRun.host.retired=0],
    ['application_rotation',f=>f.archives.channels.application.verifiedRows=0],
    ['receiver_review',f=>f.b.operating.window60m.pressureSamples=1],
    ['receiver_review',f=>f.b.operating.window60m.samples=0],
    ['receiver_review',f=>f.b.availableMiB=900],
    ['receiver_review',f=>f.b.operating.lostHistoryGroups=1],
    ['not_first_enrollment',f=>f.b.pilot.state='expired']]){
    const f=field();mutate(f);assert(assess(f).trialGaps.includes(issue),issue);
  }
});

test('only newest private aggregate is read, with no fallback to older valid data',()=>{
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'e046-'));
  const write=(n,s)=>writeFileSync(join(dir,n),s,{mode:0o600});
  try{
    assert.equal(readSource(now,dir).at,null);
    const valid=JSON.stringify(sender());
    write('1',valid);
    const latest=()=>latestReceipt(dir,/^[123]$/);
    assert.equal(latest().name,'1');
    write('2','{"format":2,'+valid.slice(1));
    assert.throws(latest);
    write('2',valid);chmodSync(join(dir,'2'),0o644);
    assert.throws(latest);
    symlinkSync(join(dir,'1'),join(dir,'3'));
    assert.throws(latest);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('new v1.1 aggregate from disk carries pool coverage and recovering I/O without raw evidence',()=>{
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'e046-'));
  try{
    const folder=join(dir,'observations'),x=sender();
    mkdirSync(folder,{mode:0o700});
    x.storage.ioPeakAvg10=1.2;
    x.storage.rechecks=[{stage:'db_connect',before:1.2,after:0.7}];
    writeFileSync(join(folder,'A-'+at+'.json'),JSON.stringify(x),{mode:0o600});
    const a=readSource(now,dir);
    assert.deepEqual(a.issues,[]);
    assert.equal(a.disk.waits,1);
    assert.deepEqual(a.connectionPool,{covered:9,signals:0,wait:'unknown'});
    assert.equal(a.sample.p95ms,12);
    assert(!JSON.stringify(a).includes('db_connect'));
    writeFileSync(join(folder,'A-'+now+'.json'),JSON.stringify(x),{mode:0o600});
    assert.throws(()=>readSource(now,dir));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
