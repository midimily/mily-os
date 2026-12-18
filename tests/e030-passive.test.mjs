import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {budget,cycle,pressure,preflightPressure,preflightReport,schedule,serviceUnit,storageReport} from '../deploy/e030/passive.mjs';
import {HostQueue} from '../p0/collector/queue.mjs';
import {HostReceiver} from '../p0/collector/receiver.mjs';
import {validateApplication} from '../p0/collector/application-protocol.mjs';
import {productRepository} from '../p0/alpha/overview.mjs';
import {continuous} from '../deploy/e031/continuous.mjs';

const normal={availableKiB:900000,totalKiB:3900000,diskBytes:2**31,inodeFree:.71,
  cpus:2,load:.3,cpuSome:.12,ioFull:.2,memFull:0};
const scope={businessId:'vite-ai',environment:'production'};
const snapshot=values=>{
  const signals={...normal,...values};
  return {pressure:pressure(signals),storage:storageReport(signals)};
};
const queues=[0,1].map(()=>({queued:0,failures:0,dropped:0,paused:0}));

test('E030 R2 retains exact disk, inode and IO cutoffs and reports all simultaneous blockers',()=>{
  const limits={diskBytes:1024**3,inodeFree:.05,ioFull:.99};
  assert.equal(snapshot(limits).pressure,null);
  for(const [key,value,reason] of [['diskBytes',1024**3-1,'disk_free_low'],
      ['inodeFree',.04999,'inode_free_low'],['ioFull',1,'io_full_high']]){
    const s=snapshot({...limits,[key]:value});
    assert.equal(s.pressure,'storage');
    assert.deepEqual(s.storage.reasons,[reason]);
    const report=preflightReport(s,'not_checked',queues);
    assert.equal(report.admitted,false);
    assert.deepEqual(report.reasons,[reason]);
    assert.equal(report.reported,false);
  }
  assert.deepEqual(snapshot({diskBytes:768*1024**2,inodeFree:.035,ioFull:2.5}).storage,
    {availableMiB:768,inodeFreePercent:3.5,ioFullAvg10:2.5,reasons:['disk_free_low','inode_free_low','io_full_high']});
});

test('E030 R2 rechecks only IO pressure for at most twenty seconds and re-evaluates every guard',async()=>{
  const io=snapshot({ioFull:1.5});
  for(const [measurements,pauses,expected] of [
    [[io,io,io],2,'storage'],[[io,snapshot({})],1,null],[[io,snapshot({load:3})],1,'cpu'],
    [[snapshot({ioFull:2,diskBytes:1000})],0,'storage'],[[snapshot({ioFull:NaN})],0,'pressure_unknown']
  ]){
    const waits=[],events=[];
    const result=await preflightPressure(()=>measurements.shift(),ms=>waits.push(ms),e=>events.push(e));
    assert.equal(result.pressure,expected);
    assert.deepEqual(waits,Array(pauses).fill(10000));
    assert.equal(events.length,pauses);
    assert(events.every(e=>e.event==='io_wait'));
    assert.equal(measurements.length,0);
  }
});

test('E030 R2 clear storage cannot mask service and queue failures',()=>{
  assert.equal(preflightReport(snapshot({}),'pass',queues).admitted,true);
  const rejected=preflightReport(snapshot({}),'fail',[{...queues[0],paused:1},queues[1]]);
  assert.equal(rejected.admitted,false);
  assert.deepEqual(rejected.reasons,['service_not_passing','queue_review']);
});

test('E030 checks whole-unit CPU, memory pressure and missing accounting',()=>{
  const ok={elapsedMs:120000,usageUsec:2400000,memoryBytes:100*1024**2,inactiveFileBytes:40*1024**2,limitEvents:0};
  assert.equal(budget(ok),null);
  assert.equal(budget({...ok,usageUsec:2400001}),'collector_cpu');
  assert.equal(budget({...ok,inactiveFileBytes:0}),'collector_memory');
  assert.equal(budget({...ok,limitEvents:1}),'collector_memory');
  assert.equal(budget({...ok,usageUsec:NaN}),'accounting_unknown');
});

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'mily-e030-'));
  const receiver=new HostReceiver(join(dir,'receiver'));
  const hostQueue=new HostQueue(join(dir,'host'));
  const appQueue=new HostQueue(join(dir,'app'),validateApplication);
  t.after(()=>{receiver.close();hostQueue.close();appQueue.close();rmSync(dir,{recursive:true,force:true});});
  const token=receiver.provision({...scope,id:'vite-ai-production-a',ttlMs:180000});
  receiver.configureApplication('vite-ai-production-a',{serviceUnit,healthProfile:'product-v1',taskKey:'approval-notice',
    ttlMs:180000,heartbeatTtlMs:180000,successTtlMs:3600000,maxBacklog:10,maxPendingAgeSeconds:300});
  const clock={time:1800000000000};
  const now=()=>clock.time;
  const calls=[];
  const deps={hostQueue,appQueue,now,guard:()=>pressure(normal),
    sampleHost:async()=>({observed_at:now(),values:{cpu:.2,memory:.5,disk:.4,inode:.3,uptime:730}}),
    sampleService:async unit=>{assert.equal(unit,serviceUnit);calls.push(unit);return {unit,state:'pass',reason:'ok',restarts:0};},
    send:async(kind,sample)=>{
      calls.push(kind);
      return kind==='host'?receiver.accept(token,sample,now()):receiver.acceptApplication(token,sample,now());
    }};
  return {receiver,clock,calls,deps};
}
test('E031: fifteen minutes of new dual receipts preserve 6/12 coverage, then both streams expire',async t=>{
  const {deps,clock,receiver}=fixture(t);
  const repo=productRepository(receiver);
  const start=clock.time;
  const send=deps.send;
  deps.send=async(kind,sample)=>{
    if(kind==='application') clock.time+=1000;
    return send(kind,sample);
  };
  let rounds=0;
  const result=await continuous({
    clock:deps.now,wait:ms=>{clock.time+=ms;},tick:()=>cycle(deps),stopped:()=>rounds>=16,
    emit:event=>{
      assert.deepEqual(event.ack,{host:'stored',application:'stored'});
      const view=repo.read(scope,clock.time+17000);
      const received=start+rounds*60000;
      assert.equal(view.checks.find(c=>c.checkId==='cpu').receivedAt,received);
      assert.equal(view.checks.find(c=>c.checkId==='service').receivedAt,received+1000);
      assert.deepEqual(view.coverage,{fresh:6,applicable:12,failed:0,expired:0});
      assert.deepEqual(view.checks.filter(c=>c.sourceReason==='not_configured').map(c=>c.checkId),
        ['live','ready','task-heartbeat','task-success','task-backlog','task-oldest']);
      assert.equal(view.health,'unknown');
      rounds++;
    }
  });
  assert.equal(result,'stopped');
  assert.equal(rounds,16);
  assert.equal(repo.read({...scope,environment:'test'},clock.time).coverage.fresh,0);
  assert.deepEqual(repo.read(scope,clock.time+180001).coverage,{fresh:0,applicable:12,failed:0,expired:6});
});
test('E030 passive pair preserves product scope, coverage and expiry without Product HTTP',async t=>{
  const {deps,clock,receiver,calls}=fixture(t);
  assert.deepEqual((await cycle(deps)).ack,{host:'stored',application:'stored'});
  assert.deepEqual(calls,[serviceUnit,'host','application']);
  assert.equal(receiver.read(scope,clock.time).coverage.fresh,5);
  const app=receiver.readApplication(scope,clock.time);
  assert.equal(app.health,'unknown');
  assert.equal(app.coverage.fresh,1);
  for(const c of app.checks.slice(1)){assert.equal(c.status,'unknown');assert.equal(c.sourceReason,'not_configured');}
  assert.equal(receiver.readApplication({...scope,environment:'test'},clock.time).coverage.fresh,0);
  clock.time+=180001;
  assert.equal(receiver.read(scope,clock.time).coverage.fresh,0);
  assert.equal(receiver.readApplication(scope,clock.time).coverage.fresh,0);
});
test('E030 actually reports a stopped service, never treats unknown probes as a pass',async t=>{
  const {deps,receiver,clock}=fixture(t);
  deps.sampleService=async unit=>({unit,state:'fail',reason:'ok',restarts:2});
  await cycle(deps);
  assert.equal(receiver.readApplication(scope,clock.time).checks[0].status,'fail');
  deps.sampleService=async unit=>({unit:'other.service',state:'pass',reason:'ok',restarts:0});
  await assert.rejects(cycle(deps),/unit_mismatch/);
  assert.equal(deps.hostQueue.status().queued,0);
});
test('E030 load, PSI, storage, missing signals and CPU spike suppress all delivery',async t=>{
  const {deps,calls}=fixture(t);
  for(const bad of [{availableKiB:500000},{availableKiB:540000},{cpuSome:20},{memFull:1},{load:1.7},
    {ioFull:2},{inodeFree:.01},{diskBytes:100},{cpus:0},{ioFull:undefined}]){
    const result=await cycle({...deps,guard:()=>pressure({...normal,...bad}),sampleHost:()=>assert.fail('busy')});
    assert.equal(result.event,'skipped');
  }
  for(const cpu of [.95,null]){
    assert.equal((await cycle({...deps,sampleHost:async()=>({values:{cpu,memory:.2}})})).event,'skipped');
  }
  assert.deepEqual(calls,[]);
});
test('E030 lost app receipt retries only the original sample and never refreshes old evidence',async t=>{
  const {deps,clock,calls,receiver}=fixture(t);
  assert.equal((await cycle({...deps,send:async(kind,s)=>{
    const receipt=await deps.send(kind,s);
    if(kind==='application')throw Error('lost');
    return receipt;
  }})).event,'failed');
  assert.equal(deps.hostQueue.status().queued,0);assert.equal(deps.appQueue.status().queued,1);
  assert.equal((await cycle(deps)).event,'deferred');
  clock.time+=180001;
  assert.deepEqual(await cycle(deps),{event:'replayed',ack:{application:'duplicate'}});
  assert.deepEqual(calls,[serviceUnit,'host','application','application']);
  assert.equal(receiver.readApplication(scope,clock.time).coverage.fresh,0);
});
test('E030 unauthorized or conflicting data stops both streams and retains the pair',async t=>{
  const {deps,calls}=fixture(t);
  const res=await cycle({...deps,send:()=>{throw Object.assign(Error(),{status:403});}});
  assert.equal(res.event,'halt');
  assert.equal((await cycle(deps)).reason,'queue_review');
  assert.deepEqual(calls,[serviceUnit]);
  assert.equal(deps.appQueue.status().queued,1);
  assert.equal(deps.hostQueue.status().paused,1);
});
test('E030 24-hour simulated cadence is sequential, bounded and cancels during wait',async()=>{
  let elapsed=0,active=0,slots=0;
  const plan={minutes:1440,clock:()=>elapsed,wait:async ms=>{elapsed+=ms;},emit:()=>{},stopped:()=>false,
    tick:async()=>{assert.equal(active++,0);assert.equal(elapsed,slots++*60000);elapsed+=250;active--;return {event:'reported'};}};
  assert.equal(await schedule(plan),'ended');assert.equal(slots,1440);
  await assert.rejects(schedule({...plan,minutes:1441}),/window/);
  elapsed=slots=0;
  assert.equal(await schedule({...plan,stopped:()=>elapsed>=60000}),'stopped');
  assert.equal(slots,1);
});
test('E030 outage trips after three attempts with backoff and no unbounded backlog',async t=>{
  const {deps,clock,calls}=fixture(t);
  const times=[];
  const actions={...deps,send:async()=>{times.push(clock.time);throw Object.assign(Error('full'),{status:503});}};
  const plan={minutes:15,clock:deps.now,wait:async ms=>{clock.time+=ms;},emit:()=>{},stopped:()=>false,tick:()=>cycle(actions)};
  assert.equal(await schedule(plan),'delivery_stopped');
  assert.deepEqual(times.map(t=>t-times[0]),[0,60000,180000]);
  assert.deepEqual(calls,[serviceUnit]);
  for(const q of [deps.hostQueue,deps.appQueue])assert.equal(q.status().queued,1);
  assert.equal(await schedule({...plan,tick:()=>cycle({...actions,guard:()=>'cpu'})}),'pressure_stopped');
});
