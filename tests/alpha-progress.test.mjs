import assert from 'node:assert/strict';
import test from 'node:test';
import {rolloutState} from '../p0/alpha/release-panel.js';
import {release} from '../scripts/release/e046/review.mjs';
import {accountRelease,candidate,cycleRelease,dashboardRelease,dayEvidence,delivery,rotationProof,round,steadyEvidence} from '../scripts/release/alpha/round.mjs';
import {next,render} from '../scripts/release/alpha/page.mjs';
import {displayProgress,route} from '../scripts/release/alpha/wechat-flow.mjs';

const now=1797840012271,started=now-15000000;
const link=()=>({evaluatedAt:now,extension:{
  registration:'enabled',authorizationExpiresAt:now+600000,utcPoints:{used:1,remaining:319},planRevision:'d'.repeat(64),
  plan:{revision:'1.0.0',activatedAt:now-300000},series:[{state:'fresh',observedAt:now-61000,receivedAt:now-60000,expiresAt:now+120000}]
}});

test('release view does not disclose missing grants or other environments',()=>{
  assert.equal(rolloutState({extension:null}).state,'hidden');
  const r=link();delete r.extension.utcPoints;
  const state=rolloutState(r);
  assert.equal(state.state,'limited');
  assert.equal(state.plan,undefined);
  assert.equal(state.last,undefined);
});

test('an arrival does not establish freshness or authorization for the new plan',()=>{
  assert.equal(rolloutState(link()).state,'received');
  for(const [expected,mutation] of [
    ['quota',x=>x.utcPoints.remaining=0],['review',x=>x.registration='revoked'],
    ['quota',x=>delete x.utcPoints.remaining],['quota',x=>x.utcPoints.used=-1],
    ['review',x=>delete x.authorizationExpiresAt],
    ['review',x=>x.authorizationExpiresAt=now],['review',x=>x.lastRejection={at:now}],
    ['late',x=>x.series[0].state='overdue'],['late',x=>x.series[0].state='expired'],
    ['partial',x=>x.series[0].state='no_samples'],['partial',x=>x.series[0].state='empty_sample'],
    ['partial',x=>x.series[0].state='partial'],['partial',x=>x.series[0].expiresAt=now],
    ['partial',x=>x.series[0].observedAt=now-300001],['waiting',x=>x.series[0].receivedAt=now-300001],
    ['waiting',x=>x.series[0].receivedAt=null],['review',x=>x.series[0].state='clock_skew']]){
    const r=link();mutation(r.extension);assert.equal(rolloutState(r).state,expected);
  }
});

function field(past){
  const at=past?now-10000000:now,event=now-11000000;
  const pair=fn=>Object.fromEntries(['host','application'].map(k=>[k,fn()]));
  const rotation=past?pair(()=>({at:event,archived:true,retired:720})):{};
  const log=past?'observed':'not_observed';
  const shared={scope:'vite-ai/production',release,observedAt:at};
  const gaps=['day_incomplete',...(past?[]:['rotation_missing_host','rotation_missing_application'])];
  const b={...shared,format:1,serviceStartedAtMs:started,serviceMinutes:Math.floor((at-started)/60000),restarts:0,
    rotations:{currentRun:rotation,log,archiveFiles:8,withoutArchive:0},test:{revision:'1.2.0',state:'configured',route:true,
    series:4,expiresAt:now+60000},productionV2:false,pilot:{state:'absent'},gaps,streams:pair(()=>({rows:3000,ageSeconds:30})),
    operating:{state:'recent',day:'incomplete',ageSeconds:50,pressureEvictions:0,lostHistoryGroups:0,
      window60m:{samples:59,missingMinutes:1,pressureSamples:0,processChanges:0,recentHostSamples:59,recentApplicationSamples:59}},
    availableMiB:12000};
  const archives={...shared,serviceStartedAtMs:started,signedToolLog:log,supplementalOnly:true,restoreVerified:false,
    currentRun:structuredClone(rotation),journal:{discarded:0,archived:past?2:0,oldestMs:at-3000000,newestMs:at-200000},
    channels:pair(()=>({files:4,latestFileMs:event-900,matchesFloor:true,verifiedRows:1440}))};
  const joint={...shared,minutes:b.serviceMinutes,grantIssued:false,reported:false,decision:'hold',retentionTimer:'active',
    productionPlan:'absent',testScope:'vite-ai/test',testRevision:'1.2.0',testReadback:'verified',longRunGaps:gaps,
    issues:past?[]:['host_rotation','application_rotation'],
    streams:pair(()=>({currentRunRotation:past,files:4,matchesFloor:true,rows:3000,ageSeconds:30,verifiedRows:1440}))};
  return {b,joint,archives};
}

test('the immediate release and supervised window check real files, current safety and distinct backups, leaving day evidence pending',()=>{
  const source={at:now-2000,issues:[]};
  function snapshot(version){
    const f=field(false),{b,joint,archives}=f;
    const since=now-95000;
    for(const x of [b,joint,archives])x.release=version;
    b.serviceStartedAtMs=archives.serviceStartedAtMs=since;
    b.serviceMinutes=joint.minutes=1;
    b.identity='local_probe';b.evidence='review_needed';
    b.gaps.push('day_window_anomaly','arrival_history_partial');
    b.operating.window60m.processChanges=version===candidate?1:0;
    const w={release:version,format:1,scope:b.scope,backupAtMs:since-1000,archives:8,pending:false,
      transaction:'1'.repeat(32),inventory:'2'.repeat(64),pin:'3'.repeat(64),
      lastReceived:Object.fromEntries(['host','application'].map(k=>[k,{sequence:30,receivedAt:since-30000}])),
      databases:['identity.sqlite','monitoring.sqlite','receiver.sqlite','trends.sqlite','resources/platform.sqlite']};
    f.cold={observedAt:now-2000,isolated:true,cutover:false,ledger:'matched_at_check',witness:w};
    f.sealed=structuredClone(w);
    return f;
  }
  const report=f=>round(source,f,[],[],now);
  const original=report(snapshot(release)),fresh=report(snapshot(candidate));
  assert.equal(route(original,now),'publish');
  assert.equal(route(fresh,now),'window');
  const blocked=structuredClone(fresh);
  blocked.source={...source,at:now-1000,account:'present',issues:['v1_receipts','traffic_insufficient'],
    recentV1:{lastThree:false,dualStored:false,live:'unknown'},sample:{complete:0,requests:0},
    connectionPool:{covered:9,signals:0}};
  assert.match(next(blocked)[1],/三轮.*没有自然业务请求/);
  assert.match(render(blocked),/未确认 \/ 未知/);
  assert.equal(fresh.day.state,'collecting');
  assert.equal(fresh.proof,null);
  assert.equal(fresh.decision,'hold');
  assert(fresh.rawSteadyGaps.includes('day_or_resources')&&fresh.rawTrialGaps.includes('host_rotation'));
  const initial=snapshot(candidate),after=snapshot(candidate);
  for(const f of [initial,after]){
    const h=f.b.operating.window60m;
    h.recentHostSamples--;h.recentApplicationSamples--;
    h.unconfirmedHostSamples=h.unconfirmedApplicationSamples=1;
  }
  initial.b.serviceMinutes=initial.joint.minutes=0;
  for(const x of [initial.b,initial.joint,initial.archives])x.observedAt=now-75000;
  initial.b.operating.ageSeconds=12;
  initial.b.gaps.push('no_recent_host','no_recent_application');
  for(const k of ['host','application'])initial.b.streams[k].rows=initial.joint.streams[k].rows=2998;
  const compare=(before,later)=>route(round(source,later,[],[before],now),now);
  assert.equal(compare(initial,after),'window');
  const rounded=structuredClone(after);
  rounded.b.serviceStartedAtMs++;
  rounded.archives.serviceStartedAtMs++;
  assert.equal(compare(initial,rounded),'window');
  rounded.b.serviceStartedAtMs++;
  rounded.archives.serviceStartedAtMs++;
  assert.equal(compare(initial,rounded),'platform');
  assert.equal(route(report(after),now),'platform');
  for(const change of [f=>f.b.gaps.pop(),f=>f.b.operating.window60m.pressureSamples++,
    f=>f.b.streams.host.rows=f.joint.streams.host.rows=3000,f=>f.b.serviceStartedAtMs--]){
    const altered=structuredClone(initial);change(altered);
    assert.equal(compare(altered,after),'platform');
  }
  after.b.operating.window60m.recentApplicationSamples--;
  assert.equal(compare(initial,after),'platform');
  for(const change of [f=>f.b.operating.window60m.processChanges++,
    f=>f.b.operating.window60m.pressureSamples++,f=>f.b.operating.lostHistoryGroups++,
    f=>f.b.streams.application.ageSeconds=f.joint.streams.application.ageSeconds=96,
    f=>f.archives.channels.host.matchesFloor=f.joint.streams.host.matchesFloor=false,
    f=>f.b.gaps.push('review_unarchived_rotation'),f=>f.b.identity='unknown',
    f=>f.b.restarts++,f=>f.b.availableMiB=900,f=>f.joint.retentionTimer='failed',
    f=>f.joint.testReadback='not_checked',f=>f.joint.issues.push('no_backup_candidate'),
    f=>f.cold.witness.release=release,f=>f.archives.journal.discarded++,
    f=>f.b.rotations.withoutArchive++,f=>f.b.operating.ageSeconds=91]){
    const f=snapshot(candidate);change(f);
    assert.notEqual(route(report(f),now),'window',String(change));
  }
});

test('only same service, matching files and a truncated log preserve previous proof',()=>{
  const current=field(false),previous=field(true);
  assert.equal(rotationProof(previous,[],now).origin,'current');
  assert.equal(rotationProof(current,[previous],now).origin,'earlier');
  assert.equal(rotationProof(current,[],now),null);
  for(const mutation of [
    p=>p.b.release='e042',p=>p.b.scope='vite-ai/test',p=>p.b.restarts++,
    p=>p.b.serviceStartedAtMs=p.archives.serviceStartedAtMs=started-1,
    p=>p.joint.grantIssued=true,p=>p.archives.journal.discarded++,
    p=>p.archives.currentRun.host.retired--,p=>p.archives.channels.application.latestFileMs--,
    p=>p.archives.channels.application.matchesFloor=false,p=>p.archives.journal.archived=0]){
    const changed=field(true);mutation(changed);
    assert.equal(rotationProof(current,[changed],now),null);
  }
  for(const mutation of [
    c=>c.b.rotations.withoutArchive=1,c=>c.b.rotations.log='unknown',c=>c.archives.journal.discarded=1,
    c=>c.archives.journal.oldestMs=started,c=>c.archives.channels.host.files=3,
    c=>c.archives.channels.application.latestFileMs++,c=>c.archives.channels.host.matchesFloor=false]){
    const changed=field(false);mutation(changed);
    assert.equal(rotationProof(changed,[previous],now),null);
  }
});

test('the desk collapses pressure consequences, preserves raw gaps and never approves a stale pair',()=>{
  const latest=field(false),prior=[field(true),latest];
  const a={at:now-93000,issues:['pressure','schema','pool_incomplete'],disk:{reasons:['io_full_high'],stop:'columns',io:1.01,waits:2},
    connectionPool:{covered:0}};
  const r=round(a,latest,[],prior,now+600000);
  assert.deepEqual(r.tasks,['pressure','cold']);
  assert.equal(r.difference,93);
  assert(r.pairedAtRead&&!r.pairedNow&&r.rawTrialGaps.includes('host_rotation'));
  assert.equal(r.decision,'hold');
  assert.equal(next(r)[2],'pnpm --silent platform:alpha backup');
  assert(!r.grantIssued);
  assert(!render(r).match(/<script|https?:|transaction|undefined|<form/));
  latest.b.pilot.state='configured';
  assert.equal(next(round(a,latest,[],prior,now))[2],'pnpm --silent platform:alpha refresh');
  const missing=round({at:null,issues:['source_missing']},{},[],[],now);
  assert.match(render(missing),/暂无/);
});

function fullDay(){
  const f=field(true),{b}=f;
  b.serviceStartedAtMs=b.observedAt-86400000;
  b.identity='local_probe';
  b.serviceMinutes=1440;
  b.evidence='observed';
  b.gaps=[];
  b.operating={...b.operating,day:'observed',minutes:1440,maxGapMs:60000,reasons:[],
    arrivalGaps:{resolution:'committed_arrivals',host:null,application:null},
    window24h:{samples:1440,missingMinutes:0,longestGapMinutes:0,pressureSamples:0,processChanges:0,
      recentHostSamples:1440,recentApplicationSamples:1440,unconfirmedHostSamples:0,unconfirmedApplicationSamples:0},
    MiB:Object.fromEntries(['memory','swap','available','free','webRss','receiver','history'].map(k=>
      [k,{min:0,max:3,last:2,delta:2}]))};
  return f;
}

test('a full graph cannot substitute for one process, resources and committed arrivals',()=>{
  const f=fullDay(),t=f.b.observedAt;
  assert.equal(dayEvidence(f,t).state,'observed');
  assert.equal(dayEvidence(f,t+180000).state,'historical');
  f.b.serviceStartedAtMs+=60000;
  f.b.serviceMinutes--;
  assert.equal(dayEvidence(f,t).state,'collecting');
  for(const change of [
    b=>b.operating.maxGapMs=90001,b=>b.restarts++,b=>b.operating.pressureEvictions++,
    b=>b.operating.arrivalGaps.resolution='minute_samples',b=>b.operating.ageSeconds=90,
    b=>b.operating.window24h.recentHostSamples--,b=>b.operating.window24h.processChanges++,
    b=>b.operating.window24h.pressureSamples++,b=>b.operating.window24h.unconfirmedApplicationSamples++,
    b=>b.operating.MiB.history=null,b=>b.gaps.push('partial_memory'),b=>b.operating.lostHistoryGroups++,
    b=>b.operating.arrivalGaps.application={endMs:t-60000,durationMs:181000}
  ]){
    const altered=fullDay();change(altered.b);
    assert.equal(dayEvidence(altered,t).state,'incomplete');
  }
  const independent=fullDay();
  independent.b.gaps.push('rotation_missing_host');
  independent.b.evidence='review_needed';
  assert.equal(dayEvidence(independent,t).state,'observed');
  assert.equal(dayEvidence(independent,t-1).state,'unknown');
});

test('E050 cannot reuse E049 arrival evidence or belong to the test scope',()=>{
  const f=field(false),older=field(true);
  for(const row of [f.b,f.archives,f.joint])row.release=dashboardRelease;
  for(const row of [older.b,older.archives,older.joint])row.release=cycleRelease;
  const empty={at:null,issues:['source_missing']};
  const r=round(empty,f,[],[older],now);
  assert.equal(r.release,dashboardRelease);
  assert.equal(r.proof,null);
  assert.equal(r.decision,'hold');
  f.b.scope='vite-ai/test';
  assert.equal(round(empty,f,[],[],now).receiver,null);
});

test('candidate progress cannot inherit a previous release, or grant visibility from another scope',()=>{
  const f=field(false);
  for(const row of [f.b,f.archives,f.joint])row.release=candidate;
  const empty={at:null,issues:['source_missing']};
  const r=round(empty,f,[],[field(true)],now);
  assert.equal(r.release,candidate);
  assert.equal(r.proof,null);
  assert.equal(r.receipt.state,'absent');
  assert.equal(r.decision,'hold');
  assert.match(render(r),/mily-os · 接收/);
  f.b.scope='vite-ai/test';
  assert.equal(round(empty,f,[],[],now).receiver,null);
});

test('steady operator evidence is bound to one production sample and never promotes historical load evidence',()=>{
  const f=field(false),b=f.b;
  for(const item of [b,f.joint,f.archives])item.release=accountRelease;
  b.productionV2=null;
  b.pilot={state:'configured',revision:'1.0.0',generation:2,issuedAt:now-800000,
    committedAt:now-780000,expiresAt:now-800000+30*86400000,used:1,remaining:319,lastReceivedMs:now-80000};
  const pair={at:now,release:b.release,scope:b.scope,metric:'wechat-execution',generation:2,
    expiresAt:b.pilot.expiresAt,sequence:4,observedAt:now-81000,receivedAt:now-80000,
    acknowledgedAt:now-79800,timer:'active',queued:0,productionHealth:'unknown'};
  const r=round({at:null,issues:['source_missing']},f,[],[],now);
  r.steady=steadyEvidence(b,pair,now);
  assert.equal(r.steady.recent,true);
  assert.match(render(r),/已核对序号 4/);
  assert.doesNotMatch(render(r),/常驻需另行批准|限时首报|人工停发|等待本代首报/);
  assert.equal(r.decision,'hold');
  assert.equal(r.pairedAtRead,false);
  assert.equal(r.day.state,'collecting');
  r.at=now+600000;
  r.steady=steadyEvidence(b,pair,r.at);
  assert.match(render(r),/历史入库记录/);
  assert.equal(next(r)[2],'');
  for(const patch of [{release:candidate},{scope:'vite-ai/test'},{generation:1},{metric:'approval-notice'},
    {at:now+1},{expiresAt:now},{sequence:3},{sequence:'4'},{timer:'inactive'},{queued:1},
    {receivedAt:now-81000},{acknowledgedAt:now-65000},{observedAt:now-900000},{productionHealth:'ok'}])
    assert.equal(steadyEvidence(b,{...pair,...patch},now),null);
  assert.equal(steadyEvidence(b,pair,pair.expiresAt),null);
  assert.equal(steadyEvidence({...b,serviceStartedAtMs:now-1000},pair,now),null);
  assert.equal(steadyEvidence({...b,pilot:{state:'revoked'}},pair,now),null);
});

test('first window and renewal count only committed in-generation receipts, revocation needs verification',()=>{
  const b=field(false).b;
  b.productionV2=null;
  b.pilot={state:'configured',generation:1,revision:'1.0.0',issuedAt:now-1200000,
    committedAt:now-1190000,expiresAt:now+600000,used:1,remaining:319,lastReceivedMs:now-4000};
  assert.equal(delivery(b).received,true);
  b.pilot.lastReceivedMs=b.pilot.committedAt-1;
  assert.equal(delivery(b).received,false);
  b.pilot.lastReceivedMs=b.pilot.expiresAt;
  b.observedAt=b.pilot.expiresAt;
  b.pilot.state='expired';b.productionV2=false;
  assert.equal(delivery(b).received,false);
  b.pilot.lastReceivedMs--;
  assert.equal(delivery(b).received,true);
  b.pilot.remaining++;
  assert.equal(delivery(b).state,'unknown');
  b.pilot={state:'revoked'};
  assert.match(next({receipt:delivery(b)})[0],/验证旧身份/);
});

test('the local desk separates a signed window from steady review and later confirmations supersede the initial empty snapshot',()=>{
  const f=field(false);
  for(const row of [f.b,f.archives,f.joint])row.release=candidate;
  f.b.productionV2=null;
  f.b.pilot={state:'configured',generation:1,revision:'1.0.0',issuedAt:now-60000,
    committedAt:now-58000,expiresAt:now+1740000,used:0,remaining:320,lastReceivedMs:null};
  const r=round({at:null,issues:['source_missing']},f,[],[],now);
  assert.match(render(r),/限时试运行 · 等待本轮首报/);
  assert.match(render(r),/正式验收.*待确认 · HOLD/);
  assert.match(render(r),/0 \/ 320/);
  const stage={at:now+50000,result:'running',step:'公众号执行队列已展示 1/3'};
  assert.equal(displayProgress(r,stage),null);
  r.at+=805000;
  const action=route(r,r.at);
  r.display=displayProgress(r,stage);
  assert.match(render(r),/产品总览已展示 1\/3/);
  assert.doesNotMatch(render(r),/0 \/ 320|等待本轮首报|三轮已展示 · 已核对停发/);
  assert.equal(route(r,r.at),action);
  assert.equal(r.receipt.received,false);
  for(const change of [x=>x.stage.result='error',x=>x.stage.step='未确认 1/3',x=>x.stage.at=now-60001,
    x=>x.r.at=x.r.receipt.expires,x=>x.r.scope='vite-ai/test',x=>x.r.receipt.generation=2,
    x=>x.r.receipt.state='revoked',x=>x.r.release=release]){
    const other=structuredClone({r,stage});change(other);
    assert.equal(displayProgress(other.r,other.stage),null);
  }
  r.shown=[1,2,3].map(sequence=>({sequence,receivedAt:now+100000+(sequence-1)*301000}));
  r.display=displayProgress(r,stage);
  assert.equal(r.display,null);
  const html=render(r);
  assert.match(html,/三轮已展示 · 已核对停发/);
  assert.match(html,/新回执后待刷新/);
  assert.doesNotMatch(html,/0 \/ 320|等待本轮首报/);
});
