import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,cpSync,mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {issuer,sample} from '../scripts/release/e039/fixture.mjs';
import {stagePilot} from '../deploy/e039/provision.mjs';
import {PlatformRegistry} from '../p0/platform/registry.mjs';
import {candidate} from '../scripts/release/alpha/round.mjs';
import {release as old} from '../scripts/release/e046/review.mjs';
import {point,record,reconcile,pairFirst,status,route,trialMs,shownTrial,limitedTraffic} from '../scripts/release/alpha/wechat-flow.mjs';
import {locate,sftpBatch,verifyDelivery} from '../scripts/release/alpha/wechat-owner.mjs';
import {observe} from '../scripts/release/alpha/wechat-watch.mjs';
import {readStopNote,stopNote} from '../scripts/release/alpha/wechat-flow.mjs';

function dir(t){
  const home=mkdtempSync(join(realpathSync(tmpdir()),'wechat-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  return home;
}
const now=Date.now();
function approved(){
  return {scope:'vite-ai/production',release:candidate,receiver:{at:now,restored:true,test:'verified',issues:[]},
    receipt:{state:'absent'},proof:{origin:'current'},day:{state:'observed'},source:{at:now,issues:[]},
    since:now-1000,pairedNow:true,tasks:['review'],rawTrialGaps:[],launchIssues:[]};
}
test('a publish cannot start a window and a window cannot be issued again',()=>{
  const r=approved();
  assert.equal(route(r,now),'window');
  r.release=old;
  assert.equal(route(r,now),'publish');
  r.day.state='collecting';
  assert.equal(route(r,now),'publish');
  r.receipt={state:'configured',expires:now+1000,trial:true};
  assert.equal(route(r,now),'hold');
  r.release=candidate;
  assert.equal(route(r,now),'resume');
  assert.equal(route(r,now+1000),'hold');
  r.receipt.trial=false;
  assert.equal(route(r,now),'steady');
  for(const state of ['revoked','expired','unknown']){
    r.receipt.state=state;
    assert.equal(route(r,now),'hold');
  }
});
test('storage pressure, stale data, cold or platform gaps block the trial',()=>{
  for(const mutate of [r=>r.scope='vite-ai/test',r=>r.launchIssues=['archive_integrity'],r=>r.receiver.restored=false,
    r=>r.receiver.test='historical',r=>r.receiver.at-=180000,r=>r.pairedNow=false,r=>r.source.at=now+1,
    r=>r.source.issues.push('pressure'),r=>r.source.issues.push('account_absent'),
    r=>r.rawTrialGaps.push('application_rotation'),r=>r.source.issues.push('traffic_insufficient')]){
    const r=approved();mutate(r);
    assert.notEqual(route(r,now),'window');
  }
});

test('only fully accounted low-volume traffic may reach the supervised decision',()=>{
  const t={state:'ok',windows:Array.from({length:9},()=>({n:0,errors:0,p95ms:null})),overall:{n:2,errors:0,p95ms:2}};
  t.windows[3]={...t.overall};
  const r=approved();
  r.source={at:now,issues:['traffic_insufficient'],trafficObserved:limitedTraffic(t),
    sample:{requests:2,errors:0},connectionPool:{covered:9,signals:0}};
  r.rawTrialGaps=['traffic_insufficient'];
  assert.equal(route(r,now),'window');
  assert.deepEqual(r.rawTrialGaps,['traffic_insufficient']);
  for(const change of [x=>x.windows.pop(),x=>x.state='partial',x=>x.windows[0]=null,
    x=>x.windows[3].p95ms=null,x=>x.windows[3].errors++,x=>x.overall.errors=null,
    x=>x.overall.n++,x=>{x.overall.n=0;x.windows[3]={...x.windows[0]};}]){
    const altered=structuredClone(t);change(altered);
    assert.equal(limitedTraffic(altered),false);
  }
  for(const k of ['v1_receipts','pool_signals','traffic_review','schema','permissions','writers','worker','pressure']){
    const changed=structuredClone(r);
    changed.source.issues.push(k);
    assert.notEqual(route(changed,now),'window');
  }
});

test('complete idle minutes and a recent skipped cycle only allow an attended window with fresh receiver proof',()=>{
  const empty={n:0,errors:0,p95ms:null};
  const t={state:'ok',windows:Array.from({length:9},()=>({...empty})),overall:empty};
  const r=approved();
  r.rawTrialGaps=['v1_receipts','traffic_insufficient'];
  r.source={at:now,issues:[...r.rawTrialGaps],trafficObserved:limitedTraffic(t),
    sample:{requests:0,errors:0,p95ms:null},connectionPool:{covered:9,signals:0},account:'present',
    dbState:'observed',heartbeat:'recent',writers:'none_seen',
    recentV1:{lastThree:false,dualStored:false,live:'unknown',eventAt:now-20000}};
  assert.equal(route(r,now),'window');
  assert.deepEqual(r.source.issues,['v1_receipts','traffic_insufficient']);
  assert.equal(r.source.sample.p95ms,null);
  for(const change of [x=>x.source.recentV1.live='fail',x=>x.source.recentV1.eventAt=now-180000,
    x=>x.source.recentV1.eventAt=now+1,x=>x.source.recentV1=null,x=>x.source.connectionPool.covered--,
    x=>x.source.connectionPool.signals++,x=>x.launchIssues.push('fresh_pair'),x=>x.pairedNow=false,
    x=>x.source.trafficObserved=false,x=>x.source.sample.errors++,x=>x.source.issues.push('product_window'),
    x=>x.source.issues.push('writers'),x=>x.source.issues.push('pressure'),x=>x.source.issues.push('permissions')]){
    const altered=structuredClone(r);change(altered);
    assert.notEqual(route(altered,now),'window',String(change));
  }
});

async function live(t){
  const owner=issuer(),destination=join(dir(t),'db');
  const {collector,grant}=owner.issue({lifetime:trialMs});
  await stagePilot({destination,pem:owner.pem,action:'enroll',grant});
  const db=new PlatformRegistry(join(destination,'platform.sqlite'));
  t.after(()=>db.close());
  const a=grant.approval;
  const read=at=>db.dashboard(grant.reader,at,a);
  const write=(seq,at)=>{
    const batch=sample(a.planRevision,at,seq);
    if(seq===1)Object.assign(batch.events[0].sample,{backlog:0,oldest_pending_age_seconds:0});
    return db.accept(collector,batch,at+5,a);
  };
  return {read,write,a};
}
const ack=(p,seq)=>({ack:'stored',ackSeq:seq,ackMs:p.receivedAt+2,observedMs:p.observedAt,
  failures:0,sqlFailures:0,halt:null,queued:0});
test('operator stop is separate from received and shown evidence and cannot qualify a renewal',()=>{
  const r={...approved(),at:now,receipt:{state:'configured',trial:true,generation:1,expires:now+500000}};
  const a={...ack({observedAt:now-2000,receivedAt:now-1200},3),confirmed:3,extra:0,
    day:Math.floor((now-1198)/86400000),discard:'do-not-copy'};
  const text=x=>'confirmed=no\nActiveState=inactive\nUnitFileState=disabled\n'+JSON.stringify(x);
  const note=stopNote(r,text(a));
  assert.equal(readStopNote(r,note).count,3);
  assert.equal(shownTrial(r,note),null);
  assert(!JSON.stringify(note).includes(a.discard));
  for(const change of [x=>x.halt='sql',x=>x.sqlFailures++,x=>x.ack='duplicate',x=>x.queued++,
    x=>x.confirmed++,x=>x.day++,x=>x.ackMs=now+1,x=>x.observedMs-=trialMs]){
    const other={...a};change(other);
    assert.throws(()=>stopNote(r,text(other)));
  }
  assert.throws(()=>stopNote(r,text(a).replace('disabled','enabled')));
  for(const change of [x=>x.scope='vite-ai/test',x=>x.receipt.expires++,x=>x.receipt.generation++,
    x=>x.receipt.state='revoked',x=>x.shown=[],x=>x.release=old]){
    const other=structuredClone(r);change(other);
    assert.equal(readStopNote(other,note),null);
  }
});
function output(active,...rows){
  return status(['field.sh: OK','confirmed='+(active?'yes':'no'),'ActiveState='+(active?'active':'inactive'),
    'UnitFileState='+(active?'enabled':'disabled'),...rows.map(x=>JSON.stringify(x))].join('\n'));
}
test('three real SQLite commits at simulated intervals, duplicate and two signed-status projections',async t=>{
  const {read,write,a}=await live(t);
  const start=Date.now(),points=[];
  assert.equal(point(read(start),a,start),null);
  for(let i=1;i<=3;i++){
    const at=start+(i-1)*300100;
    assert.equal(write(i,at).status,'stored');
    assert.equal(write(i,at).status,'duplicate');
    const p=point(read(at+100),a,at+100);
    assert(record(points,p));
    assert(!record(points,point(read(at+2000),a,at+2000)));
  }
  assert.equal(points[0].reading[0],'积压 0 条');
  const first=pairFirst(output(true,ack(points[0],1)),points[0],a.expiresAt);
  const end=output(false,ack(points[2],3),{event:'collected',...ack(points[1],2)},{event:'collected',...ack(points[2],3)});
  const result=reconcile(points,first,end,a.expiresAt);
  assert.deepEqual(result.evidence.map(p=>p.sequence),[1,2,3]);
  assert.equal(result.quality,'partial');
  assert.equal(result.productionHealth,'unknown');
  assert(!JSON.stringify(result).includes(a.planRevision));
  const report={...approved(),at:points.at(-1).receivedAt,receipt:{state:'configured',trial:true,generation:1,expires:a.expiresAt}};
  assert.equal(shownTrial(report,result).length,3);
  assert.equal(shownTrial(report,{...result,expiresAt:a.expiresAt+1}),null);
  assert.equal(shownTrial({...report,release:old},result),null);
  assert.equal(shownTrial({...report,receipt:{...report.receipt,state:'revoked'}},result),null);
  for(const fn of [s=>s.stopped=false,s=>s.latest.ackSeq=4,s=>s.latest.halt='sql',
    s=>s.latest.queued=1,s=>s.latest.ack='duplicate',s=>s.events[0].observedMs--,s=>s.events.length=0]){
    const invalid=structuredClone(end);fn(invalid);
    assert.throws(()=>reconcile(points,first,invalid,a.expiresAt));
  }
});
test('hidden, expired, missing, old or substituted measurements cannot prove a visible sample',async t=>{
  const {read,write,a}=await live(t);
  const at=Date.now();
  write(1,at);
  for(const change of [x=>x.planRevision='0'.repeat(64),x=>x.scope.environment='test',
    x=>x.scope.businessId='other',x=>x.authorizationExpiresAt=at,x=>x.checks[0].resourceKey='other',
    x=>x.checks[0].definitionVersion='1.2.0',x=>x.checks[0].value.lastHeartbeatAt=null,
    x=>x.checks[0].value.lastSuccessAt=at,x=>x.checks[0].observedAt=a.issuedAt-1,
    x=>x.checks[0].value.backlog=null,x=>x.checks[0].quality='expired',x=>x.checks=[]]){
    const x=read(at+100);change(x);
    assert.throws(()=>point(x,a,at+100));
  }
  assert.throws(()=>point(read(at+900000),a,at+900000));
  const p=point(read(at+100),a,at+100);
  assert.throws(()=>record([p],{...p,evidence:'f'.repeat(64)}));
  assert.throws(()=>record([p],{...p,observedAt:at+1000}));
  assert.throws(()=>pairFirst(output(true,ack(p,1)),p,at));
});
test('the attended window attempts a single stop on loss of its browser',async()=>{
  let calls=0;
  await assert.rejects(observe({goto:()=>Promise.reject(Error('closed'))},
    {issuedAt:now,expiresAt:now+trialMs},()=>assert.fail(),()=>calls++));
  assert.equal(calls,1);
});
test('an attended run consumes the initial empty view, ignores refreshes and stops exactly once after three points',async t=>{
  const {read,write,a}=await live(t);
  const at=Date.now();
  const replies=[read(at)],samples=[];
  for(let i=1;i<=3;i++){
    const clock=at+i*300100;
    write(i,clock);
    replies.push(read(clock+100),read(clock+200));
    samples.push(point(replies.at(-1),a,clock+200));
  }
  const frame={},origin='https://mily.midimily.com:8447/';
  let initial=0,stops=0,seen=0;
  t.mock.timers.enable({apis:['Date'],now:at});
  const card={waitFor:async()=>{},count:async()=>1,getByText:()=>card,inputValue:async()=>'vite-ai/production',
    textContent:async()=>candidate};
  const page={goto:async()=>{},url:()=>origin,mainFrame:()=>frame,locator:()=>card,
    async waitForResponse(matches){
      const data=replies[seen++];
      t.mock.timers.setTime(data.evaluatedAt);
      const reply={url:()=>origin+'monitor/api/businesses/vite-ai/production/resources',
        status:()=>200,request:()=>({method:()=>'GET'}),frame:()=>frame,json:async()=>data};
      assert(matches(reply));
      return reply;
    }};
  const phases=[];
  const receipt=await observe(page,a,()=>{
    initial++;
    return output(true,ack(samples[0],1));
  },()=>{
    stops++;
    return output(false,ack(samples[2],3),{event:'collected',...ack(samples[1],2)});
  },n=>phases.push(n));
  assert.deepEqual(phases,[0,1,2,3]);
  assert.equal(initial,1);
  assert.equal(stops,1);
  assert.equal(seen,6);
  assert.equal(receipt.evidence.length,3);
});
test('the two-file handoff only accepts a unique private receipt of the live trial',t=>{
  const home=dir(t),owner=issuer(),{grant,collector}=owner.issue({lifetime:trialMs});
  const {reader,...reduced}=grant;
  const path=join(home,'a'.repeat(32));
  const pilot={...grant.approval,state:'configured',committedAt:now,generation:1,revision:'1.0.0'};
  mkdirSync(path,{mode:0o700});
  const file=join(path,'grant.json');
  writeFileSync(file,JSON.stringify(reduced)+'\n',{mode:0o600});
  writeFileSync(join(path,'collector-token'),collector,{mode:0o600});
  const r=locate(home,pilot,owner.pem,now);
  const message='{"grants":"ok"}\n'+JSON.stringify({installation:pilot.installationId,grant:r.sha,expiresAt:pilot.expiresAt});
  verifyDelivery(message,r,now);
  assert.throws(()=>verifyDelivery(message,r,now+900000));
  assert.throws(()=>verifyDelivery(message.replace(r.sha,'0'.repeat(64)),r,now));
  assert.throws(()=>locate(home,{...pilot,generation:2},owner.pem,now));
  assert.throws(()=>locate(home,pilot,issuer().pem,now));
  writeFileSync(file,JSON.stringify(grant)+'\n');
  assert.throws(()=>locate(home,pilot,owner.pem,now));
  writeFileSync(file,JSON.stringify(reduced)+'\n');
  chmodSync(file,0o644);
  assert.throws(()=>locate(home,pilot,owner.pem,now));
  chmodSync(file,0o600);
  cpSync(path,join(home,'b'.repeat(32)),{recursive:true});
  assert.throws(()=>locate(home,pilot,owner.pem,now));
  const batch=sftpBatch();
  assert.deepEqual(batch.split('\n').filter(s=>s.startsWith('put ')).map(s=>s.split(' ')[2]),['grant.json','collector-token']);
  assert.equal(batch.split('\n').filter(s=>s.startsWith('ln ')).length,2);
  assert(!batch.includes(collector)&&!batch.includes(reader)&&!batch.includes('owner.pem'));
});
