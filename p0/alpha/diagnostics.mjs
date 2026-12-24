import {prioritize} from '../platform/diagnosis.mjs';
import {readCycle} from '../platform/cycle-bridge.mjs';
import {canViewUsage} from '../platform/usage.mjs';
import {DatabaseSync} from 'node:sqlite';
import {lstatSync,mkdtempSync,opendirSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {SelfCheck,startPulse,FRESH_FOR} from '../platform/self-check.mjs';
import {demand} from '../identity/policy.mjs';
import {productRepository} from './overview.mjs';

// A separate, constant-size probe. No application or activation schema changes.
// Only the timer writes. Failure of this optional check must not stop collection.
export function webPulse(filename='receiver.sqlite') {
  let folder,db,stop,probe;
  function close() {
    stop?.();
    try {db?.close();} catch {}
    if(folder)try {rmSync(folder,{recursive:true,force:true});} catch {}
    db=folder=probe=undefined;
  }
  try {
    folder=mkdtempSync(join(tmpdir(),'mily-pulse-'));
    db=new DatabaseSync(join(folder,'check.sqlite'));
    db.exec('PRAGMA max_page_count=16; PRAGMA synchronous=FULL; PRAGMA busy_timeout=50');
    probe=new SelfCheck(db,filename);
    stop=startPulse(probe);
  } catch {close();}
  return {close,report(now) {
    try {
      const {status,committedAt}=probe.report(now);
      return {status,committedAt,expiresAt:committedAt===null?null:committedAt+FRESH_FOR};
    } catch {return {status:'unknown',committedAt:null,expiresAt:null};}
  }};
}

// Same fixed installation and file policy as E031. No file contents, paths,
// other businesses' counts, system-wide disk statistics or inferred timer health.
export function archiveEvidence(scope,id,folder=resolve('../e031-vite-ai-production')) {
  if(scope.businessId!=='vite-ai'||scope.environment!=='production'||id!=='vite-ai-production-a')return null;
  const owned=st=>st.uid===process.getuid()&&!(st.mode&0o077);
  try {
    const dir=lstatSync(folder);
    if(!dir.isDirectory()||!owned(dir)||realpathSync(folder)!==folder)return null;
    const handle=opendirSync(folder);
    let files=0;
    try {
      for(let item;(item=handle.readSync());) {
        if(++files>10||!/^(host|application)-[a-f0-9]{64}\.json\.gz$/.test(item.name))return null;
        const st=lstatSync(join(folder,item.name));
        if(!st.isFile()||!owned(st)||st.nlink!==1||!st.size)return null;
      }
    } finally {handle.closeSync();}
    return {files};
  } catch {return null;}
}

export function readDiagnostics({store,receiver,pulse,resources,rejections,planned=false},token,requested,now=Date.now()) {
  const fence=store.beginBusinessMonitoringRead(token,requested);
  const scope=Object.freeze({businessId:fence.business.id,environment:fence.business.environment});
  const snapshot=productRepository(receiver,planned).read(scope,now);
  const rows=receiver.arrivals(scope);
  demand(Boolean(rows)===(snapshot.source.state==='enabled'),503,'installation_changed');
  const kinds=snapshot.baseProfile==='none'?[]:snapshot.baseProfile==='host'?['host']:['host','application'];
  const streams=kinds.map(kind=>{
    const checks=snapshot.checks.filter((_,i)=>kind==='host'?i<5:i>=5);
    const state=kind==='host'?snapshot.source.state:snapshot.source.applicationState;
    const selected=checks[0];
    return {kind,state,...(rows?.[kind].archive?{archive:rows[kind].archive}:{}),rows:rows?.[kind].rows??null,lastStoredAt:rows?.[kind].lastStoredAt??null,
      observedAt:selected.observedAt,receivedAt:selected.receivedAt,
      lastRejection:rows?rejections.get(rows.installationId+'/'+kind)??null:null,
      checks:checks.map(({value,...proof})=>proof)};
  });
  const platform={pulse:pulse.report(now),archive:archiveEvidence(scope,rows?.installationId)};
  const sessionUntil=store.describeSession(token).expiresAt*1000;
  const extension=resources?.diagnostics(token,scope,now)??null;
  let robot;
  if(canViewUsage(fence.subject,fence.business)&&extension?.planRevision){
    platform.analysis=readCycle(resources,extension,now);
    robot=resources?.botEvidence?.(now);
    platform.robot=robot?.point??null;
  }
  const authorizationExpiresAt=Math.min(sessionUntil,extension?.authorizationExpiresAt??sessionUntil,robot?.until??sessionUntil);
  store.finishBusinessMonitoringRead(token,fence);
  demand(authorizationExpiresAt>Date.now(),403,'access_expired');
  return {scope,evaluatedAt:now,authorizationExpiresAt,health:snapshot.health,coverage:snapshot.coverage,
    streams,platform,extension,diagnosis:prioritize(streams,platform,extension)};
}
