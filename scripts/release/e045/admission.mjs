// Read-only local evidence review. No SSH, enrollment or implicit approval.
import assert from 'node:assert/strict';
import {lstatSync,readdirSync,readFileSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {root,readJson,validatePlan,evidenceExists,missingInputs} from '../../lib/foundation.mjs';
import {auditDeliveries,revisedSha} from './peer.mjs';

export function latestReceipt(folder,pattern){
  if(!lstatSync(folder,{throwIfNoEntry:false}))return null;
  assert.equal(realpathSync(folder),folder);
  const dir=lstatSync(folder);
  assert(dir.isDirectory()&&dir.uid===process.getuid()&&!(dir.mode&0o077));
  const name=readdirSync(folder).filter(n=>pattern.test(n)).sort().at(-1);
  if(!name)return null;
  const path=join(folder,name),st=lstatSync(path);
  assert(st.isFile()&&st.uid===process.getuid()&&st.nlink===1&&!(st.mode&0o077)&&st.size<=65536);
  const raw=readFileSync(path,'utf8');
  // Count separators outside strings. JSON.parse would silently keep the last duplicate.
  let keys=0;
  const value=JSON.parse(raw,(_,v)=>{
    if(v&&typeof v==='object'&&!Array.isArray(v))keys+=Object.keys(v).length;
    if(typeof v==='number')assert(Number.isFinite(v));
    return v;
  });
  assert.equal(raw.match(/"(?:[^"\\]|\\.)*"|:/g)?.filter(t=>t===':').length,keys);
  return {name,value};
}

const latest=(folder,pattern)=>latestReceipt(folder,pattern)?.value??null;

export function reviewPhases(plan,template,supplied){
  assert.deepEqual(validatePlan(plan,evidenceExists),[]);
  const stages=plan.phases.slice(0,2);
  assert.deepEqual(stages.map(p=>p.id),['P0','P1']);
  const missing=missingInputs(template,supplied);
  return stages.map(p=>{
    const pending=p.tasks.filter(t=>t.status!=='passed').map(t=>t.id);
    const inputs=missing.filter(field=>field.requiredBy===p.id).map(field=>field.id);
    const evidenceGaps=p.tasks.filter(t=>!t.evidence.length||!t.evidence.every(evidenceExists)).map(t=>t.id);
    return {phase:p.id,total:p.tasks.length,passed:p.tasks.length-pending.length,pending,inputs,evidenceGaps};
  });
}

export function localPhases(){
  const template=readJson('config/inputs.example.json');
  const path=join(root,'.local/inputs.json'),stat=lstatSync(path,{throwIfNoEntry:false});
  if(stat)assert(stat.isFile()&&realpathSync(path)===path&&stat.size<=65536);
  return reviewPhases(readJson('config/phase-gates.json'),template,stat?readJson(path):template);
}

export function pendingPhases(gates){
  return gates.filter(g=>g.pending.length||g.inputs.length||g.evidenceGaps.length).map(g=>g.phase);
}

function resources(op){
  const day=op.window24h;
  if(!Number.isSafeInteger(op.minutes)||op.minutes<1440||!Number.isSafeInteger(op.maxGapMs)||
     op.maxGapMs<0||op.maxGapMs>90000||!isDeepStrictEqual(op.reasons,[])||
     !Number.isSafeInteger(day?.samples)||day.samples<=0||day.samples>1440||
     day.missingMinutes!==1440-day.samples||day.pressureSamples!==0||day.processChanges!==0||
     day.recentHostSamples!==day.samples||day.recentApplicationSamples!==day.samples||
     op.arrivalGaps?.host!==null||op.arrivalGaps?.application!==null)return false;
  return ['memory','swap','available','free','webRss','receiver','history'].every(k=>{
    const s=op.MiB?.[k];
    return s&&[s.min,s.max,s.last,s.delta].every(Number.isFinite)&&s.min>=0&&s.min<=s.last&&s.last<=s.max;
  });
}

export function reviewField(release,b,archives,cold,now,sealed,afterWindow=false){
  const gaps=[];
  const scope='vite-ai/production';
  if(!b||b.release!==release||b.scope!==scope||b.format!==1)return ['missing_receiver_observation'];
  const at=b.observedAt,since=b.serviceStartedAtMs;
  if(!Number.isSafeInteger(at)||now<at||now-at>=180000)gaps.push('refresh_observation');
  const op=b.operating??{};
  if(!Number.isSafeInteger(since)||since<=0||at-since<86400000||b.serviceMinutes!==Math.floor((at-since)/60000)||
    b.restarts!==0||op.day!=='observed'||op.state!=='recent'||op.arrivalGaps?.resolution!=='committed_arrivals'||
    op.pressureEvictions!==0||op.lostHistoryGroups!==0||!resources(op))gaps.push('day_or_resources');
  if(b.evidence!=='observed'||!Array.isArray(b.gaps)||b.gaps.length)gaps.push('review_platform_gaps');
  if(b.test?.state!=='configured'||b.test.revision!=='1.2.0'||b.test.route!==true||
    !Number.isSafeInteger(b.test.expiresAt)||b.test.expiresAt<=now)
    gaps.push('test_1.2.0');
  if(afterWindow===true){
    // A timed-out first grant cannot be enrolled a second time. Review only a
    // same-plan rotation, never an active grant, an ordinary expiry or revocation.
    const p=b.pilot??{};
    if(b.productionV2!==false||p.state!=='expired'||p.revision!=='1.0.0'||p.generation!==1||
       ![p.issuedAt,p.committedAt,p.expiresAt,p.lastReceivedMs].every(Number.isSafeInteger)||
       p.expiresAt-p.issuedAt!==1800000||!(0<p.issuedAt&&p.issuedAt<=p.committedAt&&
       p.committedAt<=p.lastReceivedMs&&p.lastReceivedMs<p.expiresAt&&p.expiresAt<=at))
      gaps.push('missing_expired_first_window');
    if(!cold?.witness?.databases?.includes('resources-production/platform.sqlite')||
       !(cold.witness.backupAtMs>=p.lastReceivedMs&&cold.witness.backupAtMs<=at))
      gaps.push('missing_window_backup');
  }else if(b.pilot?.state!=='absent'||b.productionV2!==false)gaps.push('not_first_enrollment');
  if(!archives||archives.release!==release||archives.scope!==scope||archives.observedAt!==at||
    archives.serviceStartedAtMs!==since||archives.journal?.discarded!==0||
    archives.signedToolLog!=='observed'||!isDeepStrictEqual(archives.currentRun,b.rotations?.currentRun))gaps.push('archive_pair');
  for(const key of ['host','application']){
    const event=b.rotations?.currentRun?.[key],file=archives?.channels?.[key];
    if(event?.archived!==true||event.retired!==720||!Number.isSafeInteger(event.at)||!(event.at>=since&&event.at<=at)||
      file?.matchesFloor!==true||![720,1440].includes(file.verifiedRows)||!Number.isSafeInteger(file.latestFileMs)||
      !(file.latestFileMs>=since&&file.latestFileMs<=at))
      gaps.push(key+'_rotation');
    const age=b.streams?.[key]?.ageSeconds;
    if(!Number.isInteger(age)||age<0||age*1000+now-at>=180000)gaps.push(key+'_stale');
  }
  const w=cold?.witness;
  const databases=['identity.sqlite','monitoring.sqlite','receiver.sqlite','trends.sqlite','resources/platform.sqlite'];
  if(!w||!isDeepStrictEqual(w,sealed)||w.release!==release||w.scope!==scope||cold.isolated!==true||cold.cutover!==false||
     cold.ledger!=='matched_at_check'||w.pending!==false||!Number.isInteger(w.archives)||w.archives<2||
     ![databases,[...databases,'resources-production/platform.sqlite']].some(list=>isDeepStrictEqual(w.databases,list))||
     !Number.isSafeInteger(w.backupAtMs)||w.backupAtMs<=0||
     !Number.isSafeInteger(cold.observedAt)||!(w.backupAtMs<=cold.observedAt&&
     cold.observedAt<=now&&cold.observedAt>=since))gaps.push('cold_recheck');
  return gaps;
}

export function localField(dir=join(root,'.local/e045')){
  const b=latest(join(dir,'observations'),/^\d{8}T\d{6}Z\.json$/);
  const archives=latest(join(dir,'archives'),/^\d{13}\.json$/);
  const cold=latest(join(dir,'verified'),/^\d{13}\.json$/);
  const tx=cold?.witness?.transaction;
  const sealed=typeof tx==='string'&&/^[0-9a-f]{32}$/.test(tx)?
    latest(join(dir,'cold'),new RegExp('^'+tx+'\\.json$')):null;
  const joint=latest(join(dir,'joint'),/^\d{8}T\d{9}Z\.json$/);
  return {b,archives,cold,sealed,joint};
}

// The authenticated test GET is made after the observation. Never borrow a previous GET.
export function jointState(release,{b,joint:j,archives:a},now){
  if(!j||!a||!b||b.release!==release||j.release!==release||a.release!==release||
     j.scope!=='vite-ai/production'||j.scope!==b.scope||j.scope!==a.scope||
     !Number.isSafeInteger(j.observedAt)||j.observedAt!==b.observedAt||j.observedAt!==a.observedAt||
     j.minutes!==b.serviceMinutes||b.serviceStartedAtMs!==a.serviceStartedAtMs||
     j.reported!==false||j.grantIssued!==false||j.decision!=='hold'||j.productionPlan!==b.pilot?.state||
     !isDeepStrictEqual(j.longRunGaps,b.gaps)||!Array.isArray(j.issues))return 'unpaired';
  for(const key of ['host','application']){
    const stream=j.streams?.[key],file=a.channels?.[key],observed=b.streams?.[key];
    if(!stream||!file||!observed||stream.rows!==observed.rows||stream.ageSeconds!==observed.ageSeconds||
       stream.files!==file.files||stream.verifiedRows!==file.verifiedRows||stream.matchesFloor!==file.matchesFloor)
      return 'unpaired';
  }
  if(j.testScope!=='vite-ai/test'||j.testRevision!=='1.2.0'||j.testReadback!=='verified'||
     j.productionPlan!=='absent'||b.productionV2!==false||b.test?.state!=='configured'||
     b.test.route!==true||b.test.revision!=='1.2.0'||b.test.series!==4||j.issues.includes('check_test')||
     !Number.isSafeInteger(b.test.expiresAt)||b.test.expiresAt<=j.observedAt)return 'unconfirmed';
  if(now<j.observedAt)return 'clock_error';
  return now-j.observedAt>=180000||b.test.expiresAt<=now?'historical':'verified';
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const afterWindow=process.argv[2]==='--after-window';
  assert.equal(process.argv.length,afterWindow?3:2);
  const {index:idx,inventory}=auditDeliveries();
  const gates=localPhases();
  const field=localField(),{b,archives,cold,sealed}=field,now=Date.now();
  const fieldGaps=reviewField(idx.releaseId,b,archives,cold,now,sealed,afterWindow);
  const testReadback=jointState(idx.releaseId,field,now);
  const pending=pendingPhases(gates);
  const manual=['capacity_review','source_and_natural_traffic','bilateral_approval'];
  if(testReadback!=='verified')manual.unshift('authenticated_test_plan');
  if(afterWindow)manual.push('three_correlated_receipts','sender_stopped','same_plan_rotation');
  console.log(JSON.stringify({release:idx.releaseId,debSha256:revisedSha,signedPair:true,inventory,scope:'vite-ai/production',
    gates,fieldGaps,pending,manual,testReadback,decision:fieldGaps.length||pending.length?'hold':'manual_review',
    localOnly:true,grantIssued:false,productionHealth:'unknown'}));
  console.log('只读评审结束。现场证据、阶段退出与双方确认分开核对。此命令不会签发或启用生产 v2。');
  process.exitCode=2;
}
