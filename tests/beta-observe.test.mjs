import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {makeReview,verifyReview} from '../scripts/beta/observe-evidence.mjs';
import {HostReceiver} from '../p0/collector/receiver.mjs';
import * as archive from '../p0/collector/rotation.mjs';
import {hostInventory} from '../scripts/beta/observe-accounting.mjs';
import {observation} from '../scripts/beta/observe-report.mjs';

// These rows test accounting only. No generated timeline enters the lab evidence.
const identity={mode:'day',build:'a',release:'b',manifest:'c',packages:{runtime:'r'}};
const start=Date.UTC(2026,11,23,23,57),day=86400000;
const exited={exit:0,running:false,oom:false,restarts:0,startedAt:start-5000,finishedAt:start+day+150};
const running={...exited,exit:null,running:true};
function fixture(initial=identity){
  const quick=initial.mode!=='day',step=quick?2000:60000,count=quick?4:1440;
  const rows=[{type:'start',...initial,start,arch:'arm64',expires:start+day-3000}];
  const stats={memory:1,peak:2,tmpUsed:3,oom:0};
  let points=0,ratioAt;
  for(let i=0;i<count;i++){
    const at=start+step*i;
    if(i&&at%day===0)points=0;
    if(i%15===0){ratioAt=at;points++;}
    rows.push({type:'tick',i,at,seq:{host:i+1,business:i+1},points:++points,ratioAt,
      hostAt:at+200,hostReceived:at+220,taskReceived:at+240,end:at+260,elapsed:i*step+260,cpuUs:i,...stats});
  }
  rows.push({type:'finish',end:start+step*count+20,elapsed:step*count+20,cpuUs:count,...stats});
  return rows;
}
const evaluate=(rows,state=exited,now=start+day+5000)=>observation(identity,rows,state,now);

test('a short verification including two valid receipts per tick cannot count towards a day',()=>{
  const short={...identity,mode:'quick'},rows=fixture(short);
  const report=observation(short,rows,{...exited,finishedAt:start+8100},start+8200);
  assert.equal(report.state,'quick_verified');
  assert.equal(report.dayComplete,false);
  assert.equal(report.production,false);
  assert.equal(report.capacityValidated,false);
  assert.equal(report.task.verified,4);
  assert.equal(report.ratio.verified,1);
  assert.throws(()=>evaluate(rows),/invalid_observation/);
});

test('counts distinct ratio windows, daily billing across UTC and observed intervals independently',()=>{
  const rows=fixture(),report=evaluate(rows);
  assert.equal(report.dayComplete,true);
  assert.equal(report.task.verified,1440);
  assert.equal(report.host.onTime,1440);
  assert.equal(report.ratio.verified,96);
  assert.equal(report.ratio.longestIntervalMs,900000);
  assert.equal(report.p95RoundMs,260);
  assert.equal(report.task.unexplained,0);
  assert.equal(report.task.pressureSkipped,null);
  assert.equal(report.task.dropped,null);
  rows[4].points++;
  assert.throws(()=>evaluate(rows),/invalid_observation/);
});

test('state comes from Docker and the latest real tick, never from a launch record',()=>{
  const partial=fixture().slice(0,3);
  const early=evaluate(partial,running,start+90000);
  assert.equal(early.state,'running');
  assert.equal(early.host.unexplained,0);
  assert.equal(early.ratio.verified,1);
  assert.equal(evaluate(partial,running,start+190000).state,'incomplete');
  const interrupted=evaluate(partial,{...exited,exit:255});
  assert.equal(interrupted.state,'incomplete');
  assert.equal(interrupted.host.unexplained,1438);
  assert.equal(interrupted.ratio.unexplained,95);
  const failed=evaluate([...partial,{type:'failed',phase:'scope'}],running,start+90000);
  assert.equal(failed.state,'incomplete');
  assert.equal(failed.phase,'scope');
  assert.equal(evaluate([],exited).dayComplete,false);
});

test('rejects log splice, swallowed tick, replay, stale ratio, backwards clocks and missing measurements',()=>{
  for(const alter of [
    rows=>{rows[0].build='other';},
    rows=>{rows[0].packages={runtime:'other'};},
    rows=>rows.splice(3,1),
    rows=>rows.splice(2,0,rows[1]),
    rows=>{rows[2].seq.business=1;},
    rows=>{rows[1].hostReceived=start;},
    rows=>{rows[16].ratioAt=start;},
    rows=>{rows[4].elapsed+=7000;},
    rows=>{delete rows[1].memory;},
    rows=>{rows[0].expires=start+10;},
    rows=>{rows[2].at=start-1;}
  ]){
    const rows=fixture().slice(0,20);
    alter(rows);
    assert.throws(()=>evaluate(rows),/invalid_observation/);
  }
});

test('all ticks still require the full duration, an orderly exit and no restarts or OOM kills',()=>{
  const rows=fixture();
  for(const state of [running,{...exited,exit:1},{...exited,oom:true},{...exited,oom:undefined},
    {...exited,restarts:1},{...exited,finishedAt:start+5000},{...exited,finishedAt:NaN}])
    assert.equal(evaluate(rows,state).dayComplete,false);
  assert.throws(()=>evaluate(rows,{...exited,startedAt:start+1000}),/invalid_observation/);
  assert.equal(evaluate(rows.slice(0,-1)).dayComplete,false);
  assert.throws(()=>evaluate(rows,exited,start+1000),/invalid_observation/);
  rows[4].oom=1;
  assert.equal(evaluate(rows).dayComplete,false);
  rows.at(-1).elapsed=day-1;
  assert.throws(()=>evaluate(rows),/invalid_observation/);
});

test('a delayed write stays late even if the next receipt arrives on schedule',()=>{
  const rows=fixture().slice(0,3);
  Object.assign(rows[2],{taskReceived:start+120000,end:start+120100,elapsed:120100});
  const r=evaluate(rows,running,start+120300);
  assert.equal(r.state,'incomplete');
  assert.equal(r.host.late,0);
  assert.equal(r.task.late,1);
  assert.equal(r.task.onTime,1);
});

test('gradual VM drift is visible without turning a wall-clock slot into a catch-up tick',()=>{
  const rows=fixture();
  for(const [index,r] of rows.slice(1).entries())r.elapsed+=index*400;
  const report=evaluate(rows);
  assert.equal(report.maxClockStepMs,400);
  assert.equal(report.clockDriftMs,576000);
  assert.equal(report.host.longestIntervalMs,60000);
  assert.equal(report.dayComplete,true);
  rows[10].elapsed+=5001;
  assert.throws(()=>evaluate(rows),/invalid_observation/);
});

test('real receiver archives 512 samples at tick 1,025 without losing a report',t=>{
  const receiver=new HostReceiver(':memory:',undefined,archive);
  t.after(()=>receiver.close());
  const scope={businessId:'demo-queue',environment:'test'};
  const token=receiver.provision({...scope,id:'demo',ttlMs:180000});
  const sample=JSON.parse(readFileSync('docs/integration/wire/host.json'));
  for(let i=1;i<=1440;i++){
    const now=start+(i-1)*60000;
    const receipt=receiver.accept(token,{...sample,sequence:i,observed_at:now},now);
    assert.equal(receipt.status,'stored');
    const actual=receiver.arrivals(scope).host;
    const inventory=hostInventory(actual,i);
    assert.equal(inventory.hot+inventory.archived,i);
    if(i===1025){
      assert.equal(inventory.hot,513);
      assert.equal(inventory.archived,512);
      assert.throws(()=>hostInventory({...actual,rows:1025},i),/invalid_host_inventory/);
    }
  }
  const last=receiver.arrivals(scope).host;
  assert.equal(last.rows,928);
  assert.equal(last.archive.blocks,1);
  assert.throws(()=>hostInventory({...last,archive:{...last.archive,pruned:1}},1440),/invalid_host_inventory/);
});

function inviteTimeline(mode='day'){
  const sha='1'.repeat(64),plan='2'.repeat(64);
  const run={mode,flow:'invitation-v1',build:'trial',image:mode==='rehearsal'?null:'sha256:'+sha,
    driver:sha,manifest:sha,operator:sha,accounting:sha,workflow:sha,kitRelease:sha,release:sha,
    packages:{runtime:sha,operator:sha,standard:sha,skill:sha,sdk:sha}};
  const rows=fixture(run),count=rows.length-2;
  rows[0].plan=plan;
  rows[0].expires=start+day-75000;
  for(const r of rows.slice(1,-1)){
    const blocks=Number(r.i>=1024);
    r.inventory={hot:r.i+1-blocks*512,hotLimit:1024,blocks,archived:blocks*512,pruned:0};
    if(r.i===count/2)r.rotation={at:r.at,expires:rows[0].expires+day,generation:2,keyGeneration:2,plan,
      oldDenied:true,pendingDenied:true,replayDenied:true,audited:true};
  }
  rows.at(-1).retired={businessDenied:true,hostDenied:true,audited:true};
  return {run,rows};
}

test('invited day requires on-time rotation, archived counts, post-expiry reads and revocation evidence',()=>{
  const {run,rows}=inviteTimeline();
  const report=observation(run,rows,exited,start+day+1000);
  assert.equal(report.dayComplete,true);
  assert.equal(report.invitation.retired,true);
  assert.equal(report.invitation.afterInitialExpiry,true);
  assert.equal(report.host.inventory.archived,512);
  const mid=observation(run,rows.slice(0,721),running,start+720*60000);
  assert.equal(mid.invitation.rotation,null);
  assert.equal(mid.invitation.retired,false);
  assert.equal(mid.dayComplete,false);
  for(const alter of [
    r=>delete r[721].rotation,
    r=>r[721].rotation.plan='a'.repeat(64),
    r=>r[721].rotation.at=r[719].at,
    r=>r[721].rotation.expires++,
    r=>r[721].rotation.oldDenied=false,
    r=>r[721].rotation.replayDenied=false,
    r=>r[721].rotation.audited=false,
    r=>r[800].rotation=r[721].rotation,
    r=>r[1025].inventory.archived=0,
    r=>delete r[1024].inventory,
    r=>r[0].expires=start+day,
    r=>r.at(-1).retired.hostDenied=false,
    r=>delete r.at(-1).retired,
    r=>delete r[1].memory
  ]){
    const sample=structuredClone(rows);
    alter(sample);
    assert.throws(()=>observation(run,sample,exited,start+day+1000),/invalid_observation/);
  }
});

test('a synthetic rehearsal cannot be counted as a Linux quick or full run',()=>{
  const {run,rows}=inviteTimeline('rehearsal');
  for(const r of rows.slice(1)){
    for(const field of ['memory','peak','cpuUs','tmpUsed','oom'])delete r[field];
  }
  const local=observation(run,rows,{...exited,finishedAt:start+8200},start+9000);
  assert.equal(local.state,'rehearsal_verified');
  assert.equal(local.peakBytes,null);
  assert.equal(local.hostSource,'synthetic');
  assert.equal(local.invitation.afterInitialExpiry,false);
  assert.equal(local.dayComplete,false);
  for(const mode of ['day','quick']){
    assert.throws(()=>observation({...run,mode},rows,exited,start+day+1000),/invalid_observation/);
  }
});

test('offline review replays a real Linux short run and rejects changed or incomplete evidence',()=>{
  const bytes=readFileSync(new URL('../docs/acceptance/beta-invitation-linux-quick-2026-12-23.json',import.meta.url));
  const expected='3dbca770c88beb165de20f453dd6cd6830c958ef0da06e82bf767f06eab6016a';
  const record=JSON.parse(bytes);
  const {container,identity,events,eventsSha256}=record;
  const now=container.finishedAt+1000;
  const report=verifyReview(bytes,expected,now);
  assert.equal(report.state,'quick_verified');
  assert.equal(report.dayComplete,false);
  assert.equal(report.offlineReplay,true);
  assert.equal(report.manualReviewRequired,true);
  assert.equal(report.invitation.retired,true);
  assert.equal(report.eventsSha256,eventsSha256);
  assert.equal(makeReview(identity,container,events,eventsSha256,now).sha256,expected);
  assert.throws(()=>verifyReview(bytes,'0'.repeat(64),now),/invalid_review/);
  assert.throws(()=>verifyReview(Buffer.concat([bytes,Buffer.from(' ')]),expected,now),/invalid_review/);
  assert.throws(()=>makeReview(identity,{...container,exit:1},events,eventsSha256,now),/invalid_review/);
  const altered=structuredClone(events);
  altered[2].extraField='unexpected';
  const sha=createHash('sha256').update(altered.map(r=>JSON.stringify(r)+'\n').join('')).digest('hex');
  assert.throws(()=>makeReview(identity,container,altered,eventsSha256,now),/invalid_review/);
  assert.throws(()=>makeReview(identity,container,altered,sha,now),/invalid_review/);
});
