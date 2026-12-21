// Stateless decisions. The operator must subsequently approve any change in a real terminal.
import assert from 'node:assert/strict';
import {candidate} from './round.mjs';
import {release as prior} from '../e046/review.mjs';
import {businessReading,resourceView} from '../../../p0/alpha/resource-panel.js';

const scope='vite-ai/production';
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const time=x=>Number.isSafeInteger(x)&&x>0;
export const trialMs=1800000;
export const lifeMs=900000;
export const stepMs=300000;

// Empty minutes count as log coverage, never as evidence of good latency.
export function limitedTraffic(t){
  return t?.state==='ok'&&Array.isArray(t.windows)&&t.windows.length===9&&
    t.windows.every(w=>w&&Number.isSafeInteger(w.n)&&w.n>=0&&w.errors===0&&
      (w.n===0?w.p95ms===null:Number.isSafeInteger(w.p95ms)&&w.p95ms>=0))&&
    t.overall?.n===t.windows.reduce((n,w)=>n+w.n,0)&&t.overall.errors===0&&
    (t.overall.n===0?t.overall.p95ms===null:Number.isSafeInteger(t.overall.p95ms)&&t.overall.p95ms>=0);
}

// Only for the attended first window. Final admission also requires the live
// receiver's fresh host AND application streams in launchIssues and route.
export function sourceBlocks(s,now=Date.now()){
  const v=s.recentV1;
  const recent=time(v?.eventAt)&&v.eventAt<=s.at&&s.at<=now&&now-v.eventAt<180000&&
    (v.live==='pass'||(v.live==='unknown'&&v.dualStored===false))&&
    s.account==='present'&&s.heartbeat==='recent'&&s.dbState==='observed'&&s.writers==='none_seen';
  const covered=s.trafficObserved===true&&Number.isSafeInteger(s.sample?.requests)&&
    s.sample.requests>=0&&s.sample.errors===0&&s.connectionPool?.covered===9&&s.connectionPool.signals===0;
  return s.issues.filter(k=>!(k==='traffic_insufficient'&&covered)&&!(k==='v1_receipts'&&recent));
}

export function route(r,now){
  if(r.scope!==scope||![prior,candidate].includes(r.release)||!time(r.receiver?.at)||
      now<r.receiver.at||now-r.receiver.at>=180000)return 'refresh';
  const p=r.receipt;
  if(p.state!=='absent'){
    if(p.state==='configured'&&p.expires>now&&r.release===candidate)return p.trial?'resume':'steady';
    return 'hold';
  }
  if(!r.receiver.restored)return 'backup';
  if(r.launchIssues?.length!==0||r.receiver.test!=='verified')return 'platform';
  if(r.release===prior)return 'publish';
  // launchIssues independently verifies archive files, retention, current
  // pressure, identity, uptime and fresh traffic even during a partial day.
  const reviewed=['day_or_resources','review_platform_gaps','archive_pair','host_rotation',
    'application_rotation','joint_incomplete','receiver_review'];
  if(r.receiver.issues.some(k=>!reviewed.includes(k)))return 'platform';
  if(!r.source?.at||r.source.at<r.since||r.source.at>now||now-r.source.at>=180000)return 'source';
  if(r.source.issues.includes('pressure'))return 'pressure';
  if(r.source.issues.includes('account_absent'))return 'account';
  if(!r.pairedNow||sourceBlocks(r.source,now).length||
     r.rawTrialGaps.some(k=>!r.receiver.issues.includes(k)&&!r.source.issues.includes(k)))return 'hold';
  return 'window';
}

// Validate a single point on the exact authenticated projection used by the product page.
// This version deliberately cannot publish a lastSuccessAt or prove successful execution.
export function point(data,grant,now){
  const {planRevision,issuedAt,expiresAt}=grant;
  assert(hash(planRevision)&&planRevision===data.planRevision&&time(issuedAt)&&time(expiresAt));
  assert(time(now)&&issuedAt<=now&&now<expiresAt&&time(data.evaluatedAt)&&
    data.evaluatedAt>=issuedAt&&Math.abs(now-data.evaluatedAt)<=15000);
  const {checks}=resourceView(data,{id:'vite-ai',environment:'production'},Math.max(0,now-data.evaluatedAt));
  assert.equal(checks.length,1);
  const [c]=checks;
  assert(c.definitionId==='wechat_execution'&&c.definitionVersion==='1.0.0'&&
    c.template==='task.v1'&&c.resourceKey==='wechat-execution'&&c.name==='公众号执行队列');
  if(c.receivedAt===null&&c.quality==='missing'&&c.observedAt===null&&c.evidenceId===null)return null;
  assert(c.quality==='partial'&&c.value?.lastSuccessAt===null&&hash(c.evidenceId));
  const {observedAt:o,receivedAt:t,expiresAt:end}=c;
  assert(time(o)&&time(t)&&time(end)&&o>=issuedAt&&t>=issuedAt&&t<expiresAt&&
    o<=t+5000&&t<=data.evaluatedAt&&end<=Math.min(t,o)+lifeMs&&end>now);
  const {backlog:n,oldestPendingAgeSeconds:age,lastHeartbeatAt:beat}=c.value;
  assert(Number.isSafeInteger(n)&&n>=0&&n<=500&&Number.isSafeInteger(age)&&age>=0&&(n!==0||age===0));
  assert(time(beat)&&beat<=o+5000&&beat+lifeMs>now);
  return {observedAt:o,receivedAt:t,evidence:c.evidenceId,reading:businessReading(c)};
}

export function record(points,p){
  if(!p)return false;
  const latest=points.at(-1);
  if(latest?.evidence===p.evidence){
    assert.deepEqual(p,latest);
    return false;
  }
  assert(!points.some(v=>v.evidence===p.evidence));
  if(latest)assert(p.receivedAt>latest.receivedAt&&p.observedAt-latest.observedAt>=stepMs-5000&&
    p.observedAt-latest.observedAt<lifeMs);
  points.push(p);
  return true;
}

// Only a small projection of status may leave the maintainer process. Ignore historical
// journal entries unless they match the current plan's browser samples exactly.
export function status(text){
  const lines=text.split(/\r?\n/);
  function one(key){
    const values=lines.filter(s=>s.startsWith(key+'='));
    assert.equal(values.length,1);
    return values[0].slice(key.length+1);
  }
  const rows=lines.filter(s=>s.startsWith('{')).map(s=>JSON.parse(s));
  assert(rows.length>=1&&rows.length<=3&&!('event' in rows[0]));
  const active=one('confirmed')==='yes'&&one('ActiveState')==='active'&&one('UnitFileState')==='enabled';
  const stopped=one('confirmed')==='no'&&one('ActiveState')==='inactive'&&one('UnitFileState')==='disabled';
  assert(active||stopped);
  return {active,stopped,latest:rows[0],events:rows.slice(1)};
}

function matched(ack,p,until){
  return !!ack&&ack.ack==='stored'&&ack.queued===0&&ack.failures===0&&ack.sqlFailures===0&&
    ack.halt===null&&ack.observedMs===p.observedAt&&time(ack.ackSeq)&&time(ack.ackMs)&&
    ack.ackMs>=ack.observedMs&&ack.ackMs<until&&Math.abs(ack.ackMs-p.receivedAt)<15000;
}

export function pairFirst(state,p,until){
  assert(state.active&&matched(state.latest,p,until));
  return state.latest.ackSeq;
}

export function reconcile(points,first,state,until){
  assert(points.length===3&&state.stopped&&time(first));
  const mid=state.events.find(s=>s.event==='collected'&&s.ackSeq===first+1);
  assert(matched(mid,points[1],until)&&matched(state.latest,points[2],until)&&state.latest.ackSeq===first+2);
  // Preserve only a release-scoped transport receipt. Do not export values, identities or full plans.
  return {format:1,scope,release:candidate,metric:'wechat-execution',revision:'1.0.0',
    generation:1,expiresAt:until,
    evidence:points.map(({observedAt,receivedAt},i)=>({sequence:first+i,observedAt,receivedAt})),
    stopped:true,quality:'partial',productionHealth:'unknown',steadyApproved:false};
}

// A manual status cannot certify the browser or supply a server receipt time.
// Keep it separate from the automatic comparison and all grant decisions.
export function stopNote(r,text){
  const s=status(text),a=s.latest;
  assert(s.stopped&&a.ack==='stored'&&a.halt===null&&a.queued===0&&a.failures===0&&a.sqlFailures===0);
  assert(a.confirmed===a.ackSeq&&a.extra===0&&a.day===Math.floor(a.ackMs/86400000));
  const note={type:'operator_status',release:r.release,scope:r.scope,expires:r.receipt.expires,
    recordedAt:r.at,count:a.confirmed,observedAt:a.observedMs,ackAt:a.ackMs,stopped:true};
  assert(readStopNote(r,note));
  return note;
}

export function readStopNote(r,n){
  const x=r.receipt;
  if(!n||r.shown||r.display||r.scope!==scope||r.release!==candidate||!x?.trial||x.generation!==1||
     !['configured','expired'].includes(x.state)||!time(x.expires)||x.expires!==n.expires||
     n.type!=='operator_status'||n.release!==candidate||n.scope!==scope||n.stopped!==true||
     ![r.at,n.recordedAt,n.observedAt,n.ackAt,n.count].every(time)||n.count>Math.ceil(trialMs/stepMs)||
     n.observedAt<x.expires-trialMs+(n.count-1)*(stepMs-5000)||n.observedAt>n.ackAt||
     n.ackAt>=x.expires||n.ackAt>n.recordedAt||n.recordedAt>r.at||
     (x.received&&x.last>n.ackAt+15000))return null;
  return {count:n.count,ackAt:n.ackAt,recordedAt:n.recordedAt};
}

// While the signed trial is current, show the local observer's progress independently
// of the older pre-flight quota snapshot. Never use it as a receipt or to change route().
export function displayProgress(r,stage){
  const x=r.receipt;
  if(r.shown||r.scope!==scope||r.release!==candidate||x?.state!=='configured'||x.generation!==1||
     !x.trial||!time(x.expires)||!time(r.at)||r.at>=x.expires||stage?.result!=='running'||
     !time(stage.at)||stage.at<x.expires-trialMs||stage.at>r.at||typeof stage.step!=='string')return null;
  const match=/^公众号执行队列已展示 ([123])\/3$/.exec(stage.step);
  return match?{count:Number(match[1]),at:stage.at}:null;
}

// For the local progress view only. A cached display receipt is never an authorization.
export function shownTrial(r,x){
  if(!x||r.release!==candidate||r.scope!==scope||!r.receipt.trial||
     !['configured','expired'].includes(r.receipt.state)||r.receipt.generation!==1||
     x.format!==1||x.release!==candidate||x.scope!==scope||x.metric!=='wechat-execution'||
     x.revision!=='1.0.0'||x.generation!==1||x.stopped!==true||x.quality!=='partial'||
     x.productionHealth!=='unknown'||x.steadyApproved!==false||!time(x.expiresAt)||
     x.expiresAt!==r.receipt.expires||!Array.isArray(x.evidence)||x.evidence.length!==3)return null;
  return x.evidence.every((p,i,a)=>time(p?.observedAt)&&time(p.receivedAt)&&time(p.sequence)&&
    p.observedAt>=x.expiresAt-trialMs&&p.receivedAt>=x.expiresAt-trialMs&&
    p.receivedAt<x.expiresAt&&p.receivedAt<=r.at&&p.observedAt<=p.receivedAt+5000&&
    (!i||(p.sequence===a[i-1].sequence+1&&p.observedAt-a[i-1].observedAt>=stepMs-5000&&
      p.observedAt-a[i-1].observedAt<lifeMs&&p.receivedAt>a[i-1].receivedAt)))?
    x.evidence.map(p=>({sequence:p.sequence,receivedAt:p.receivedAt})):null;
}
