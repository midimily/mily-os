// Two independent snapshots. This module has no enrollment or dispatch path.
import {isDeepStrictEqual} from 'node:util';
import {jointState,pendingPhases,reviewField} from '../e045/admission.mjs';

export const release='e045-df40dd6ab274bb70ce35dc7b';
const scope='vite-ai/production';
const count=n=>Number.isSafeInteger(n)&&n>=0;
const channels=['host','application'];
const dayGaps=['arrival_history_partial','day_incomplete','day_insufficient','day_window_anomaly'];

function coldMatched(cold,sealed,since,now){
  const w=cold?.witness;
  if(!w||w.format!==1||!isDeepStrictEqual(w,sealed)||!count(w.backupAtMs)||!count(cold.observedAt)||
     !count(since)||cold.observedAt<since||cold.observedAt>now||w.backupAtMs>cold.observedAt||
     !/^[a-f0-9]{64}$/.test(w.inventory)||!/^[a-f0-9]{64}$/.test(w.pin)||
     !/^[a-f0-9]{32}$/.test(w.transaction)||!count(w.archives)||w.archives>20)return false;
  return channels.every(key=>{
    const row=w.lastReceived?.[key];
    return count(row?.sequence)&&count(row.receivedAt)&&row.receivedAt>0&&row.receivedAt<=w.backupAtMs;
  });
}

function receiver(field,now){
  const {b,joint:j,archives:a,cold,sealed}=field;
  if(b?.release!==release||b.scope!==scope||b.format!==1||!count(b.observedAt)||!count(b.serviceStartedAtMs)||
     b.serviceStartedAtMs<=0||b.observedAt<b.serviceStartedAtMs||!count(b.serviceMinutes)||
     b.serviceMinutes!==Math.floor((b.observedAt-b.serviceStartedAtMs)/60000)||!Array.isArray(b.gaps))
    return {at:null,issues:['missing_receiver_observation'],day:false,streams:[],plan:'unknown'};
  const issues=reviewField(release,b,a,cold,now,sealed);
  const test=jointState(release,field,now);
  if(test!=='verified')issues.push('test_readback');
  if(test==='unpaired'||j.retentionTimer!=='active'||j.issues.length)issues.push('joint_incomplete');
  const hour=b.operating?.window60m;
  if(b.restarts!==0||b.operating?.state!=='recent'||!count(b.operating?.ageSeconds)||
     b.operating.ageSeconds>=90||!count(b.availableMiB)||b.availableMiB<1024||
     b.operating.pressureEvictions!==0||b.operating.lostHistoryGroups!==0||
     !count(hour?.samples)||hour.samples<1||hour.samples>60||hour.missingMinutes!==60-hour.samples||
     hour.pressureSamples!==0||hour.processChanges!==0||hour.recentHostSamples!==hour.samples||
     hour.recentApplicationSamples!==hour.samples)
    issues.push('receiver_review');
  const restored=!issues.includes('cold_recheck')&&coldMatched(cold,sealed,b.serviceStartedAtMs,now);
  if(!restored&&!issues.includes('cold_recheck'))issues.push('cold_recheck');
  const streams=channels.map(key=>{
    const stream=b.streams?.[key],archive=a?.channels?.[key];
    const ok=!issues.includes('archive_pair')&&!issues.includes(key+'_rotation')&&
      count(archive?.files)&&archive.files>0&&archive.verifiedRows<=archive.files*720&&
      b.rotations?.withoutArchive===0&&a.journal?.archived>=2;
    if(!ok)issues.push(key+'_rotation');
    if(!count(stream?.rows)||stream.rows===0||!count(stream.ageSeconds))issues.push(key+'_stale');
    return {key,rows:count(stream?.rows)?stream.rows:null,age:count(stream?.ageSeconds)?stream.ageSeconds:null,
      rotation:ok,files:ok?archive.files:null,checkedRows:ok?archive.verifiedRows:null};
  });
  if(b.gaps.some(gap=>!dayGaps.includes(gap))||(!b.gaps.length&&b.evidence!=='observed'))issues.push('receiver_review');
  const day=!issues.includes('day_or_resources')&&!issues.includes('review_platform_gaps');
  const recent=hour&&[hour.samples,hour.pressureSamples,hour.processChanges].every(count)?
    {samples:hour.samples,pressure:hour.pressureSamples,changes:hour.processChanges}:null;
  return {at:b.observedAt,minutes:b.serviceMinutes,earliest:b.serviceStartedAtMs+86400000,recent,
    freeMiB:count(b.availableMiB)?b.availableMiB:null,streams,test,day,restored,issues:[...new Set(issues)],
    plan:b.productionV2===false&&b.pilot?.state==='absent'?'absent':'review'};
}

export function review(source,field,gates,now){
  const b=receiver(field,now);
  // Same short evidence window, not proof that the end-to-end business sample arrived.
  const paired=source.at!==null&&b.at!==null&&[source.at,b.at].every(t=>t<=now&&now-t<180000);
  const trial=[...source.issues,...b.issues.filter(k=>!['day_or_resources','review_platform_gaps'].includes(k))];
  if(!paired)trial.push('pair_refresh');
  const pending=pendingPhases(gates);
  return {format:1,stage:'E046',asOf:now,scope,release,metric:'wechat-execution',revision:'1.0.0',
    source,receiver:b,paired,trialGaps:trial,steadyGaps:[...new Set([...trial,...b.issues,...pending])],
    phases:gates.map(({phase,passed,total})=>({phase,passed,total})),
    manual:['capacity','source_impact','login','owners_and_stop','bilateral_approval'],
    decision:'hold',productionHealth:'unknown',performanceProven:false,grantIssued:false,localOnly:true};
}
