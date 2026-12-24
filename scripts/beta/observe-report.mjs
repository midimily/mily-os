import {isDeepStrictEqual} from 'node:util';
import {hostInventory} from './observe-accounting.mjs';

const hash=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const valid=n=>Number.isSafeInteger(n)&&n>=0;
function requireFact(value){if(!value)throw Error('invalid_observation');}
function stream(expected){
  return {expected,verified:0,onTime:0,late:0,longestIntervalMs:null,
    pressureSkipped:null,dropped:null,unexplained:null};
}

// The local launch record binds the expected build and kit to one Docker ID.
// A row only counts after both durable receipts and the scoped HTTPS reads.
export function observation(identity,rows,state,now=Date.now()){
  const day=identity.mode==='day',step=day?60000:2000,count=day?1440:4;
  const rehearsal=identity.mode==='rehearsal',invited=identity.flow==='invitation-v1';
  requireFact(invited||identity.flow===undefined);
  requireFact(hash(identity.accounting)||!invited&&identity.accounting===undefined);
  if(rehearsal)requireFact(invited&&identity.image===null);
  if(invited){
    requireFact([identity.driver,identity.release,identity.manifest,identity.kitRelease,identity.operator,identity.workflow,
      ...['sdk','runtime','operator','standard','skill'].map(role=>identity.packages?.[role])].every(hash));
    requireFact(rehearsal||/^sha256:[a-f0-9]{64}$/.test(identity.image));
  }
  const [first,...events]=rows;
  const report={...identity,production:false,capacityValidated:false,dayComplete:false,
    state:'incomplete',exit:state.running?null:state.exit,oom:rehearsal?null:state.oom,
    hostSource:rehearsal?'synthetic':'linux',
    host:stream(count),task:stream(count),ratio:stream(Math.ceil(count/15))};
  requireFact((rehearsal||day||identity.mode==='quick')&&valid(now));
  if(!first||first.type==='failed'){
    if(first)report.phase=first.phase;
    return report;
  }
  const {type,start,arch,expires,plan,...binding}=first;
  requireFact(type==='start'&&isDeepStrictEqual(identity,binding)&&valid(start)&&valid(expires)&&
    valid(state.startedAt)&&state.startedAt<=start&&start-state.startedAt<=150000&&
    start<=now+5000&&expires>start+(invited?count/2:count-1)*step&&expires<=start+86400000);
  let effective=expires;
  if(invited){
    requireFact(hash(plan)&&(!day||expires<start+(count-1)*step));
    report.invitation={plan,initialExpires:expires,rotation:null,afterInitialExpiry:false,retired:false};
  }else requireFact(plan===undefined);
  Object.assign(report,{arch,start,expectedEnd:start+step*count,lastRead:null,peakBytes:0,tmpMaxBytes:0,cpuUs:0,
    maxRoundMs:0,maxClockStepMs:0,clockDriftMs:0});
  if(rehearsal)Object.assign(report,{peakBytes:null,tmpMaxBytes:null,cpuUs:null});
  let n=0,last=start,elapsed=0,ratioAt,finished=false,failed=false,dayPoints=0,utc;
  const received={},rounds=[];
  function record(key,stamp,due){
    const row=report[key];
    row.verified++;
    if(stamp<due+step)row.onTime++;
    else row.late++;
    if(received[key])row.longestIntervalMs=Math.max(row.longestIntervalMs??0,stamp-received[key]);
    received[key]=stamp;
  }
  for(const r of events){
    requireFact(!finished&&!failed);
    if(r.type==='failed'){
      report.phase=r.phase;
      failed=true;
      continue;
    }
    const clockStep=Math.abs((r.end-last)-(r.elapsed-elapsed));
    requireFact(valid(r.end)&&valid(r.elapsed)&&r.end>=last&&r.end<=now+5000&&r.elapsed>=elapsed&&clockStep<=5000);
    if(!rehearsal)requireFact([r.cpuUs,r.tmpUsed,r.memory,r.peak,r.oom].every(valid)&&
      r.memory>0&&r.peak>=r.memory&&r.cpuUs>=report.cpuUs);
    report.maxClockStepMs=Math.max(report.maxClockStepMs,clockStep);
    report.clockDriftMs=r.elapsed-(r.end-start);
    elapsed=r.elapsed;
    if(!rehearsal){
      report.cpuUs=r.cpuUs;
      report.peakBytes=Math.max(report.peakBytes,r.peak);
      report.tmpMaxBytes=Math.max(report.tmpMaxBytes,r.tmpUsed);
      if(r.oom)report.oom=true;
    }
    if(r.type==='finish'){
      requireFact(n===count&&r.end>=report.expectedEnd&&elapsed>=count*step&&r.end<=report.expectedEnd+15000);
      requireFact(r.rotation===undefined);
      if(invited){
        requireFact(report.invitation.rotation&&(!day||report.invitation.afterInitialExpiry)&&
          isDeepStrictEqual(r.retired,{businessDenied:true,hostDenied:true,audited:true}));
        report.invitation.retired=true;
      }
      finished=true;
      report.end=r.end;
      continue;
    }
    const due=start+n*step;
    if(invited&&n===count/2){
      const a=r.rotation;
      requireFact(a&&valid(a.at)&&a.at>=due&&a.at>=last&&a.at<=r.at&&a.at<expires&&
        isDeepStrictEqual(a,{at:a.at,expires:expires+86400000,generation:2,keyGeneration:2,plan,
          oldDenied:true,pendingDenied:true,replayDenied:true,audited:true}));
      report.invitation.rotation=a;
      effective=a.expires;
    }else requireFact(r.rotation===undefined);
    requireFact(r.type==='tick'&&r.i===n&&n<count&&r.seq?.host===n+1&&r.seq?.business===n+1&&
      [r.at,r.hostAt,r.hostReceived,r.taskReceived,r.ratioAt].every(valid)&&
      r.at>=last&&r.at>=due&&r.hostAt>=r.at&&r.hostReceived>=r.hostAt&&
      r.taskReceived>=r.hostReceived&&r.taskReceived<effective&&r.end>=r.taskReceived);
    if(invited&&r.hostAt>=expires&&r.at>=expires)report.invitation.afterInitialExpiry=true;
    if(identity.accounting){
      const {hot,hotLimit,blocks,archived,pruned}=r.inventory??{};
      try{
        report.host.inventory=hostInventory({rows:hot,archive:{blocks,archived,pruned,hotLimit}},n+1);
      }catch{throw Error('invalid_observation');}
    }else requireFact(r.inventory===undefined);
    const current=Math.floor(r.taskReceived/86400000);
    dayPoints=(current===utc?dayPoints:0)+(n%15===0?2:1);
    requireFact(r.points===dayPoints);
    utc=current;
    if(n%15===0){
      ratioAt=r.at;
      record('ratio',r.taskReceived,due);
    }
    requireFact(r.ratioAt===ratioAt);
    record('host',r.hostReceived,due);
    record('task',r.taskReceived,due);
    rounds.push(r.end-r.at);
    report.maxRoundMs=Math.max(report.maxRoundMs,r.end-r.at);
    report.lastRead=last=r.end;
    n++;
  }
  report.elapsedMs=elapsed;
  report.p95RoundMs=rounds.sort((a,b)=>a-b)[Math.ceil(n*.95)-1]??null;
  const interrupted=failed||(!rehearsal&&(report.oom!==false||state.restarts!==0))||
    report.host.late||report.task.late;
  for(const [key,every] of [['host',1],['task',1],['ratio',15]]){
    const row=report[key];
    const due=state.running&&!failed?Math.min(row.expected,Math.ceil(Math.floor((now-start)/step)/every)):row.expected;
    row.unexplained=Math.max(0,due-row.verified);
  }
  if(!interrupted&&state.running&&now<start+(n+1)*step+5000)report.state='running';
  if(!interrupted&&finished&&state.running===false&&state.exit===0&&
     valid(state.finishedAt)&&state.finishedAt>=report.end&&state.finishedAt<=now+5000){
    report.state=rehearsal?'rehearsal_verified':day?'day_observed':'quick_verified';
    report.dayComplete=day;
  }
  return report;
}
