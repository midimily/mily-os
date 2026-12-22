// Historical observations are display evidence only. Never rewrite a signed operator's gate.
import assert from 'node:assert/strict';
import {lstatSync,readdirSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {isDeepStrictEqual as equal} from 'node:util';
import {root} from '../../lib/foundation.mjs';
import {latestReceipt,jointState,reviewField,pendingPhases} from '../e045/admission.mjs';
import {review,release as previous} from '../e046/review.mjs';

export const cycleRelease='e049-8991974bfd505950d7657794';
export const dashboardRelease='e050-c6ef1ebff0667346cead9d03';
export const accountRelease='e048-fe5c42ec7f1aa9ae3a5bf0b8';
export const candidate='e047-08cae2ee82922ed28e1018b5';
const scope='vite-ai/production';
const channels=['host','application'];
const dateOk=n=>Number.isSafeInteger(n)&&n>1600000000000&&n<4102444800000;
// observe.py computes wall start = wall_ms - monotonic_ms + systemd_ms.
// Truncating the two clocks independently can shift the estimate by 1 ms.
// Never apply this to receipt times, uptime, or same-snapshot joins.
export const sameStartEstimate=(a,b)=>dateOk(a)&&dateOk(b)&&Math.abs(a-b)<=1;
const iso=t=>new Date(t).toISOString().replace(/[-:.]/g,'');
export const localTime=t=>dateOk(t)?new Date(t+28800000).toISOString().slice(0,19).replace('T',' '):'暂无';
const exact=(dir,name)=>latestReceipt(dir,{test:v=>v===name})?.value;

export function history(dir=join(root,'.local/e045')){
  const logs=join(dir,'archives');
  if(!lstatSync(logs,{throwIfNoEntry:false}))return [];
  assert.equal(realpathSync(logs),logs);
  const results=[];
  for(const name of readdirSync(logs).filter(s=>/^\d{13}\.json$/.test(s)).sort().slice(-48)){
    const t=Number(name.slice(0,13));
    if(!dateOk(t))continue;
    const archives=exact(logs,name);
    const b=exact(join(dir,'observations'),iso(t).slice(0,15)+'Z.json');
    if(b?.observedAt!==t||archives?.observedAt!==t)continue;
    const joint=exact(join(dir,'joint'),iso(t)+'.json');
    results.push({b,archives,joint});
  }
  return results;
}

function bound({b,archives:a},now){
  return b?.format===1&&[previous,candidate,accountRelease,cycleRelease,dashboardRelease].includes(b.release)&&b.scope===scope&&a?.release===b.release&&a.scope===scope&&
    dateOk(b.serviceStartedAtMs)&&dateOk(b.observedAt)&&b.observedAt>=b.serviceStartedAtMs&&b.observedAt<=now&&
    b.serviceStartedAtMs===a.serviceStartedAtMs&&b.observedAt===a.observedAt&&b.restarts===0&&
    b.serviceMinutes===Math.floor((b.observedAt-b.serviceStartedAtMs)/60000)&&
    b.rotations?.withoutArchive===0&&a.journal?.discarded===0&&a.signedToolLog===b.rotations.log&&
    equal(a.currentRun,b.rotations.currentRun)&&['observed','not_observed'].includes(a.signedToolLog)&&
    a.supplementalOnly===true&&a.restoreVerified===false&&
    channels.every(k=>{
      const f=a.channels?.[k];
      return f?.matchesFloor===true&&Number.isInteger(f.files)&&f.files>0&&f.files<=10&&
        f.verifiedRows===720*Math.min(2,f.files)&&dateOk(f.latestFileMs)&&f.latestFileMs<=b.observedAt;
    })&&a.channels.host.files+a.channels.application.files===b.rotations.archiveFiles;
}

function observed({b,archives:a}){
  return a.signedToolLog==='observed'&&Number.isSafeInteger(a.journal.archived)&&a.journal.archived>=2&&
    channels.every(k=>{
      const e=a.currentRun[k],f=a.channels[k];
      return e?.archived===true&&e.retired===720&&dateOk(e.at)&&e.at>=b.serviceStartedAtMs&&e.at<=b.observedAt&&
        f.latestFileMs>=b.serviceStartedAtMs&&Math.abs(f.latestFileMs-e.at)<60000&&
        a.journal.oldestMs<=e.at&&a.journal.newestMs>=e.at;
    });
}

// Evaluate only the present receiver for a supervised first window. Do not infer
// that a rotation happened in this process from a previous process's archive.
export function launchIssues(field,now,prior=[]){
  const {b,archives:a,joint:j}=field;
  if(!bound(field,now)||!(observed(field)||(a.signedToolLog==='not_observed'&&
     equal(a.currentRun,{})&&a.journal.archived===0)))return ['archive_integrity'];
  if(jointState(b.release,field,now)!=='verified'||j.retentionTimer!=='active'||
     j.issues.some(k=>!['host_rotation','application_rotation'].includes(k)))return ['joint_or_test'];
  const op=b.operating,h=op?.window60m,issues=[];
  const since=b.serviceStartedAtMs,at=b.observedAt;
  const background=['day_short','day_incomplete','day_window_anomaly','arrival_history_partial',
    'rotation_missing_host','rotation_missing_application'];
  if(!Array.isArray(b.gaps)||b.gaps.some(k=>!background.includes(k))||
     b.evidence!==(b.gaps.length?'review_needed':'observed')||
     !['launch_event','local_probe'].includes(b.identity)||!Number.isSafeInteger(b.availableMiB)||
     b.availableMiB<1024||b.pilot?.state!=='absent')issues.push('receiver_state');
  // The rolling hour can include the one planned switch. Its first new
  // process sample must be visible, with zero restarts and no pressure.
  const switchSeen=b.release===candidate&&b.serviceMinutes<60&&h?.processChanges===1;
  // Only attribute a single paired unknown to startup when the first snapshot
  // actually recorded it before either channel had written in this invocation.
  // The same number of unknowns must remain, with newer files and samples on
  // both channels. The full-day assessment still reports the missing evidence.
  const oneUnknown=w=>w?.samples>=2&&w.samples<=60&&w.missingMinutes===60-w.samples&&
    w.recentHostSamples===w.samples-1&&w.recentApplicationSamples===w.samples-1&&
    w.unconfirmedHostSamples===1&&w.unconfirmedApplicationSamples===1;
  const startup=switchSeen&&oneUnknown(h)&&prior.some(row=>{
    const first=row.b,early=first?.operating?.window60m;
    return bound(row,now)&&first.release===candidate&&sameStartEstimate(first.serviceStartedAtMs,since)&&
      first.observedAt-since<60000&&first.observedAt<at&&first.operating?.state==='recent'&&
      jointState(candidate,row,first.observedAt)==='verified'&&row.joint.retentionTimer==='active'&&
      early?.processChanges===1&&early.pressureSamples===0&&oneUnknown(early)&&
      at-(op.ageSeconds+1)*1000>first.observedAt&&channels.every(k=>
        first.gaps.includes('no_recent_'+k)&&first.observedAt-first.streams[k].ageSeconds*1000<since&&
        b.streams[k].rows>first.streams[k].rows&&at-(b.streams[k].ageSeconds+1)*1000>first.observedAt);
  });
  if(op?.state!=='recent'||op.pressureEvictions!==0||op.lostHistoryGroups!==0||
     !Number.isSafeInteger(op.ageSeconds)||op.ageSeconds<0||op.ageSeconds>=90||
     !Number.isSafeInteger(h?.samples)||h.samples<1||h.samples>60||h.missingMinutes!==60-h.samples||
     h.pressureSamples!==0||(h.processChanges!==0&&!switchSeen)||
     (!startup&&(h.recentHostSamples!==h.samples||h.recentApplicationSamples!==h.samples)))issues.push('recent_resources');
  const fresh=age=>Number.isSafeInteger(age)&&age>=0&&at-(age+1)*1000>=since&&
    now-at+(age+1)*1000<180000;
  if(!fresh(op?.ageSeconds)||!channels.every(k=>Number.isSafeInteger(b.streams[k].rows)&&
    b.streams[k].rows>0&&fresh(b.streams[k].ageSeconds)))issues.push('fresh_pair');
  return issues;
}

// Reuse proof of a past event only for the exact same process and unchanged, rechecked files.
// A new rotation, conflicting log or missing boundary invalidates continuity.
export function rotationProof(latest,prior,now){
  if(!bound(latest,now))return null;
  const {b,archives:a}=latest;
  const proof=(record,origin)=>({origin,observedAt:record.b.observedAt,eventAt:record.archives.currentRun.host.at,
    files:b.rotations.archiveFiles,rows:a.channels.host.verifiedRows+a.channels.application.verifiedRows});
  if(observed(latest))return proof(latest,'current');
  const trimmed=row=>row.archives.signedToolLog==='not_observed'&&equal(row.archives.currentRun,{})&&
    row.archives.journal.archived===0&&dateOk(row.archives.journal.oldestMs)&&
    row.archives.journal.oldestMs<=row.archives.journal.newestMs&&row.archives.journal.newestMs<=row.b.observedAt;
  if(!trimmed(latest))return null;
  let earliestLog=a.journal.oldestMs;
  for(const row of [...prior].filter(v=>v.b?.observedAt<b.observedAt).sort((x,y)=>y.b.observedAt-x.b.observedAt)){
    if(!bound(row,now)||row.b.release!==b.release||row.b.serviceStartedAtMs!==b.serviceStartedAtMs||
       !equal(a.channels,row.archives.channels))return null;
    if(observed(row)){
      if(!channels.every(k=>row.archives.currentRun[k].at<earliestLog)||
        jointState(b.release,row,row.b.observedAt)!=='verified'||row.joint.retentionTimer!=='active'||
        !channels.every(k=>row.joint.streams[k].currentRunRotation===true))return null;
      return proof(row,'earlier');
    }
    if(!trimmed(row))return null;
    earliestLog=Math.min(earliestLog,row.archives.journal.oldestMs);
  }
  return null;
}

// The rolling database can span several deployments. Never count older samples
// as uptime or silently accept incomplete resource/arrival data.
export function dayEvidence(field,now){
  const {b,archives,cold,sealed}=field;
  const op=b?.operating;
  if(![previous,candidate,accountRelease,cycleRelease,dashboardRelease].includes(b?.release)||b.scope!==scope||b.format!==1||!dateOk(b.observedAt)||
     !dateOk(b.serviceStartedAtMs)||
     b.observedAt>now||b.observedAt<b.serviceStartedAtMs||!Array.isArray(b.gaps)||
     b.serviceMinutes!==Math.floor((b.observedAt-b.serviceStartedAtMs)/60000))return {state:'unknown'};
  const horizon=b.serviceStartedAtMs+86400000;
  const gapEnd=channels.map(k=>op?.arrivalGaps?.[k]?.endMs).filter(t=>dateOk(t)&&t<=b.observedAt);
  const earliest=Math.max(horizon,...gapEnd.map(t=>t+86400000));
  const raw=reviewField(b.release,b,archives,cold,b.observedAt,sealed);
  const gaps=b.gaps.filter(k=>!['rotation_missing_host','rotation_missing_application'].includes(k));
  const w=op?.window24h;
  const complete=!raw.includes('day_or_resources')&&!gaps.length&&
    (b.gaps.length?b.evidence==='review_needed':b.evidence==='observed')&&
    ['launch_event','local_probe'].includes(b.identity)&&Number.isSafeInteger(op?.ageSeconds)&&op.ageSeconds>=0&&op.ageSeconds<90&&
    w?.samples>=960&&w.unconfirmedHostSamples===0&&w.unconfirmedApplicationSamples===0&&
    Number.isInteger(w.longestGapMinutes)&&w.longestGapMinutes>=0&&w.longestGapMinutes<=w.missingMinutes&&
    b.availableMiB>=1024&&!raw.includes('host_stale')&&!raw.includes('application_stale');
  const recent=now-b.observedAt<180000;
  const state=complete?(recent?'observed':'historical'):b.observedAt<horizon?'collecting':'incomplete';
  return {state,at:b.observedAt,minutes:b.serviceMinutes,earliest,recent,
    samples:Number.isInteger(w?.samples)?w.samples:null,remaining:Math.max(0,Math.ceil((earliest-b.observedAt)/60000))};
}

// A configured plan is not an observation. A receipt must belong to the
// current generation and occur before expiry, including after a renewal.
export function delivery(b){
  const p=b?.pilot;
  if(!p||![previous,candidate,accountRelease,cycleRelease,dashboardRelease].includes(b.release)||b.scope!==scope||!dateOk(b.observedAt))return {state:'unknown'};
  if(['absent','revoked'].includes(p.state)&&b.productionV2===false)return {state:p.state};
  if(!['configured','expired'].includes(p.state)||p.revision!=='1.0.0'||
      !Number.isSafeInteger(p.generation)||p.generation<1||
      ![p.issuedAt,p.committedAt,p.expiresAt].every(dateOk)||p.issuedAt>p.committedAt||
      p.committedAt>=p.expiresAt||p.committedAt>b.observedAt||
      (p.expiresAt>b.observedAt)!==(p.state==='configured')||
      ![p.used,p.remaining].every(n=>Number.isSafeInteger(n)&&n>=0)||p.used+p.remaining!==320||
      p.expiresAt-p.issuedAt!==(p.generation===1?1800000:30*86400000))return {state:'unknown'};
  const received=dateOk(p.lastReceivedMs)&&p.lastReceivedMs>=p.committedAt&&p.lastReceivedMs<p.expiresAt&&
    p.lastReceivedMs<=b.observedAt;
  return {state:p.state,trial:p.generation===1,generation:p.generation,received,
    last:received?p.lastReceivedMs:null,expires:p.expiresAt,used:p.used,remaining:p.remaining};
}

// The local verifier compares the two clocks at capture time. A saved pair
// describes just that sample, never the current state of the sender or its load.
export function steadyEvidence(b,pair,now){
  const x=delivery(b);
  if(x.state!=='configured'||x.trial||!x.received||!pair||now>=x.expires||
     !dateOk(now)||pair.release!==b.release||pair.scope!==scope||pair.metric!=='wechat-execution'||
     pair.generation!==x.generation||pair.expiresAt!==x.expires||pair.receivedAt!==x.last||
     pair.timer!=='active'||pair.queued!==0||pair.productionHealth!=='unknown'||
     !Number.isSafeInteger(pair.sequence)||pair.sequence<=3)return null;
  const {at,sequence,observedAt,receivedAt,acknowledgedAt}=pair;
  if(![at,observedAt,acknowledgedAt,b.serviceStartedAtMs].every(dateOk)||
     b.serviceStartedAtMs>receivedAt||observedAt<b.pilot.committedAt||
     observedAt>acknowledgedAt||observedAt>receivedAt+5000||acknowledgedAt>=x.expires||
     Math.abs(acknowledgedAt-receivedAt)>=15000||acknowledgedAt>at+5000||
     at>now||at-observedAt>=600000||at-acknowledgedAt>=600000)return null;
  return {at,sequence,observedAt,receivedAt,acknowledgedAt,
    recent:now-observedAt<600000&&now-acknowledgedAt<600000&&now-receivedAt<600000};
}

function candidateReview(source,field,gates,now){
  const {b,archives,cold,sealed,joint}=field;
  const afterWindow=delivery(b).state==='expired';
  const issues=reviewField(b.release,b,archives,cold,now,sealed,afterWindow);
  const test=jointState(b.release,field,now);
  if(test!=='verified')issues.push('test_readback');
  if(test==='unpaired'||joint.retentionTimer!=='active'||joint.issues.length)issues.push('joint_incomplete');
  const w=cold?.witness;
  const restored=!issues.includes('cold_recheck')&&!issues.includes('missing_window_backup')&&
    (!afterWindow||w?.backupAtMs>=b.pilot.expiresAt)&&/^[0-9a-f]{32}$/.test(w?.transaction)&&
    [w.pin,w.inventory].every(x=>/^[0-9a-f]{64}$/.test(x))&&w.format===1&&w.archives<=20&&
    channels.every(k=>Number.isSafeInteger(w.lastReceived?.[k]?.sequence)&&w.lastReceived[k].sequence>=0&&
      dateOk(w.lastReceived[k].receivedAt)&&w.lastReceived[k].receivedAt<=w.backupAtMs);
  if(!restored&&!issues.includes('cold_recheck'))issues.push('cold_recheck');
  const h=b.operating?.window60m;
  if(!h||h.missingMinutes!==60-h.samples||b.operating.ageSeconds>=90||b.operating.state!=='recent'||
     b.restarts!==0||b.availableMiB<1024||h.processChanges!==0||h.pressureSamples!==0||
     h.samples<1||h.recentHostSamples!==h.samples||h.recentApplicationSamples!==h.samples||
     b.operating.lostHistoryGroups!==0||b.operating.pressureEvictions!==0)issues.push('receiver_review');
  const receiver={at:b.observedAt,test,restored,issues,minutes:b.serviceMinutes,earliest:b.serviceStartedAtMs+86400000,
    plan:delivery(b).state,streams:channels.map(key=>({key,rows:b.streams?.[key]?.rows??null}))};
  const paired=[source.at,b.observedAt].every(t=>dateOk(t)&&t<=now&&now-t<180000);
  const trialGaps=[...source.issues,...issues.filter(k=>!['day_or_resources','review_platform_gaps'].includes(k))];
  if(!paired)trialGaps.push('pair_refresh');
  return {receiver,paired,trialGaps,steadyGaps:[...new Set([...trialGaps,...issues,...pendingPhases(gates)])]};
}

export function round(source,field,gates,prior,now){
  const {b,joint}=field;
  const day=dayEvidence(field,now);
  const release=[candidate,accountRelease,cycleRelease,dashboardRelease].includes(b?.release)?b.release:previous;
  const report=release!==previous&&day.state!=='unknown'?candidateReview(source,field,gates,now):review(source,field,gates,now);
  const r=report.receiver;
  const checked=r.at!==null&&r.at<=now;
  const proof=checked?rotationProof(field,prior,now):null;
  const a=source.at&&source.at<=now?source:null;
  const pairedAtRead=!!a&&checked&&a.at>=b.serviceStartedAtMs&&Math.abs(a.at-r.at)<180000;
  const match=checked&&['historical','verified'].includes(r.test);
  const tasks=[];
  if(!a||(checked&&a.at<b.serviceStartedAtMs))tasks.push('source');
  else if(a.issues.includes('pressure'))tasks.push('pressure');
  else if(a.issues.some(k=>k!=='source_refresh'&&(k!=='v1_receipts'||!a.issues.includes('source_refresh'))))tasks.push('source_review');
  const hour=b?.operating?.window60m;
  if(!checked||!match||!proof||joint?.retentionTimer!=='active'||joint.issues.some(k=>!['host_rotation','application_rotation'].includes(k))||
     b.availableMiB<1024||b.operating?.state!=='recent'||!(hour?.samples>0)||hour.pressureSamples!==0||hour.processChanges!==0||
     hour.recentHostSamples!==hour.samples||hour.recentApplicationSamples!==hour.samples||
     b.operating.pressureEvictions!==0||b.operating.lostHistoryGroups!==0||
     r.plan!=='absent'||b.gaps.some(k=>!['rotation_missing_host','rotation_missing_application','day_incomplete',
       'day_window_anomaly','day_insufficient','arrival_history_partial'].includes(k)))tasks.push('platform');
  if(checked&&!r.restored)tasks.push('cold');
  if(!tasks.length&&(!report.paired||r.issues.some(k=>['host_stale','application_stale'].includes(k))))tasks.push('refresh');
  if(!tasks.length)tasks.push('review');
  const since=checked?b.serviceStartedAtMs:null;
  const receipt=checked?delivery(b):{state:'unknown'};
  if(['configured','expired','revoked'].includes(receipt.state))tasks.splice(0,tasks.length,'followup');
  const restore=checked&&r.restored?{at:field.cold.observedAt,databases:field.cold.witness.databases.length,
    archives:field.cold.witness.archives,backup:field.cold.witness.backupAtMs}:null;
  return {stage:'Alpha',release,scope,since,at:now,source:a,pairedAtRead,day,receipt,restore,
    difference:pairedAtRead?Math.round(Math.abs(a.at-r.at)/1000):null,
    receiver:checked?r:null,proof,tasks,launchIssues:checked?launchIssues(field,now,prior):['missing_receiver'],
    decision:'hold',grantIssued:false,health:'unknown',
    pairedNow:report.paired,rawTrialGaps:report.trialGaps,rawSteadyGaps:report.steadyGaps,
    timeline:prior.filter(row=>bound(row,now)&&row.b.release===release&&row.b.serviceStartedAtMs===since).map(row=>({
      at:row.b.observedAt,files:row.b.rotations.archiveFiles,rotation:observed(row),
      readback:jointState(release,row,row.b.observedAt)==='verified'
    })).slice(-6)};
}
