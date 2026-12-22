// Only the root-installed systemd worker can create this private socket.
// The Web process exposes no network endpoint for inference or activation.
import {connect} from 'node:net';
import {closeSync,constants,fstatSync,lstatSync,openSync,readFileSync} from 'node:fs';
import {cycleScope,cycleModel,cycleMs,evidenceCodes,validSelection} from './cycle.mjs';
import {prioritize} from './diagnosis.mjs';
import {digest} from './activation.mjs';
import {productRepository} from '../alpha/overview.mjs';

const folder='/run/mily-ai-cycle';
export function cycleBinding(q,bot){
  return digest(JSON.stringify([cycleScope,q.plan,q.issuedAt,q.expiresAt,bot?.plan??null,bot?.until??null]));
}
function parent(){
  const s=lstatSync(folder);
  if(!s.isDirectory()||s.gid!==process.getgid()||s.uid===process.getuid()||(s.mode&0o777)!==0o750)
    throw Error('cycle_directory');
  return s.uid;
}
export function projectCycle({receiver,resources,pulse},at=Date.now()){
  const q=resources?.queueEvidence?.(at);
  if(!q||q.expiresAt<=at||q.issuedAt>at)return null;
  const product=productRepository(receiver).read({businessId:'vite-ai',environment:'production'},at);
  if(product.source.state!=='enabled'||receiver.activeId({businessId:'vite-ai',environment:'production'})!=='vite-ai-production-a')return null;
  const streams=['host','application'].map((kind,i)=>({kind,
    state:i?product.source.applicationState:product.source.state,
    checks:i?product.checks.slice(5):product.checks.slice(0,5)}));
  const {findings}=prioritize(streams,{pulse:pulse.report(at)},null);
  const bot=resources.botEvidence?.(at);
  return {scope:cycleScope,at,until:Math.min(q.expiresAt,bot?.until??Infinity),
    binding:cycleBinding(q,bot),codes:evidenceCodes(findings,q,at,bot?.point)};
}
export function startCycleBridge(context){
  if(!context.resources?.queueEvidence)return ()=>{};
  const path=folder+'/collect.sock';
  let sent;
  const tick=()=>{
    try{
      const file=lstatSync(path,{throwIfNoEntry:false});
      if(!file||!file.isSocket()||file.uid!==parent()||file.gid!==process.getgid()||
        (file.mode&0o777)!==0o660||file.nlink!==1)return;
      const id=file.ino+'/'+file.ctimeMs;
      if(id===sent)return;
      sent=id;
      const client=connect({path},()=>{
        try{client.end(JSON.stringify(projectCycle(context)));}catch{client.destroy();}
      });
      client.setTimeout(2000,()=>client.destroy());
      client.on('error',()=>client.destroy());
    }catch{/* optional local worker offline */}
  };
  const timer=setInterval(tick,5000);
  timer.unref();
  return ()=>clearInterval(timer);
}
export function validateReport(raw,binding,now){
  const {model,state,at,until,priority}=raw;
  if(raw.scope!==cycleScope||raw.binding!==binding||model!==cycleModel||
    !Number.isSafeInteger(at)||at>now||!Number.isSafeInteger(until)||until<=now||
    !['ranked','pending','limit','key','invalid'].includes(state)||
    (state==='ranked'?!validSelection(priority,priority):!Array.isArray(priority)||priority.length))return null;
  if(now-at>=2*cycleMs)return {state:'stale',at};
  return {at,model,state,priority,expiresAt:Math.min(until,at+2*cycleMs)};
}
export function readCycle(resources,extension,now){
  try{
    const uid=parent();
    const q=resources?.queueEvidence?.(now);
    if(!q||q.plan!==extension?.planRevision||extension.registration!=='enabled')return null;
    const fd=openSync(folder+'/latest.json',constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const file=fstatSync(fd);
      if(!file.isFile()||file.uid!==uid||file.gid!==process.getgid()||file.nlink!==1||
         file.size>2048||(file.mode&0o777)!==0o640)return null;
      return validateReport(JSON.parse(readFileSync(fd)),cycleBinding(q,resources.botEvidence?.(now)),now);
    }finally{closeSync(fd);}
  }catch{return null;}
}
