import { createServer } from 'node:http';
import { spawn,execFileSync } from 'node:child_process';
import { randomBytes,timingSafeEqual } from 'node:crypto';
import { mkdir,readFile,writeFile,rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { POLICY,parseExecution,parseStatus,readLimited } from './protocol.mjs';
import { ExecutionJournal } from './journal.mjs';
import { TaskCgroups } from './cgroups.mjs';
import { recoverExecutions } from './recovery.mjs';

if(process.platform!=='linux')throw new Error('EXECUTOR_REQUIRES_LINUX');
const leaseFd=process.env.MILY_EXECUTOR_LEASE_FD;
if(!/^\d+$/.test(leaseFd??'')||!readFileSync('/proc/self/fdinfo/'+leaseFd,'utf8').includes('FLOCK  ADVISORY  WRITE'))throw new Error('EXECUTOR_LEASE_REQUIRED');
const config=JSON.parse(await readFile('executor-config.json','utf8'));
if(typeof config.key!=='string'||!/^[a-f0-9]{64}$/.test(config.key))throw new Error('INVALID_EXECUTOR_KEY');
const key=Buffer.from('Bearer '+config.key);
for(const path of ['/usr/bin/timeout','/usr/bin/prlimit'])execFileSync(path,['--version'],{stdio:'ignore'});
const cgroups=new TaskCgroups();await cgroups.verifyRoot();
const journal=new ExecutionJournal('executor/jobs.sqlite');
const recovery=await recoverExecutions(journal,cgroups,'executor/jobs');
const jobs=new Map();let requests=0,closing=false,unavailable=false;
const recent=()=>journal.rows().filter(row=>row.status==='finished').map(row=>({id:row.id,reason:row.reason,...JSON.parse(row.metrics)}));
const authorized=req=>{const value=Buffer.from(req.headers.authorization??'');return value.length===key.length&&timingSafeEqual(value,key)};
const send=(res,status,body)=>{if(!res.destroyed){res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(body))}};
function kill(job) {
  // Stable cgroup identity handles the running task; the wrapper also covers pre-entry cancellation.
  try{cgroups.kill(job.id)}catch{unavailable=true}
  const child=job.child;if(!child?.pid||child.exitCode!==null||child.signalCode!==null)return;
  try {
    const pids=readFileSync(`/proc/${child.pid}/task/${child.pid}/children`,'utf8').trim().split(/\s+/).filter(Boolean);
    for(const pid of pids)if(/^\d+$/.test(pid))try{process.kill(Number(pid),'SIGKILL')}catch{}
    if(!pids.length)process.kill(child.pid,'SIGKILL');
  }catch{try{process.kill(-child.pid,'SIGKILL')}catch{}}
}
async function execute(code,signal) {
  const id=randomBytes(12).toString('hex'),job={id,startedAt:Date.now(),peakRssBytes:null,rssSamples:0,reason:null};
  jobs.set(id,job);let recorded=false,dir,timer,poll,exited=Promise.resolve(),result;
  const fail=reason=>{job.reason??=reason;kill(job)},abort=()=>fail('CANCELLED');signal.addEventListener('abort',abort,{once:true});
  try {
    if(signal.aborted)throw new Error('CANCELLED');
    // Commit ownership before creating any file, cgroup or child. Recovery never guesses from a PID.
    journal.begin(id,job.startedAt);recorded=true;
    dir=resolve('executor/jobs','job-'+id);await mkdir(dir);
    await cgroups.create(id);
    const childKey=randomBytes(32).toString('hex');
    await writeFile(resolve(dir,'child.capnp'),`using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
 services = [(name="runner",worker=(
  modules=[(name="worker.js",esModule=embed "../../worker.js")],compatibilityDate="2026-09-04",globalOutbound="deny",
  bindings=[(name="LOADER",workerLoader=(id="isolated")),(name="HARNESS",text=embed "../../harness.js"),(name="KEY",text="${childKey}")]
 )),(name="deny",network=(allow=[]))],
 sockets=[(name="http",address="127.0.0.1:0",http=(),service="runner")]);`);
    if(signal.aborted)throw new Error('CANCELLED');
    job.child=spawn('/usr/bin/timeout',['--foreground','--signal=KILL','5s','/usr/local/bin/mily-executor-launch','job',id],
      {cwd:dir,env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8'},detached:true,stdio:['ignore','pipe','pipe','pipe']});
    const child=job.child;let exitResolve;exited=new Promise(resolve=>{exitResolve=resolve});
    child.once('error',()=>{fail('START_FAILED');exitResolve()});
    child.once('close',(code,signal)=>{job.exitCode=code;job.exitSignal=signal;exitResolve()});
    let logBytes=0;
    for(const stream of [child.stdout,child.stderr]){
      let suffix='';stream.on('data',data=>{
        logBytes+=data.length;if(logBytes>65536)fail('OUTPUT_LIMIT');
        const part=suffix+data.toString();if(part.includes('MILY_EXECUTOR_ENTERED'))job.entered=true;
        suffix=part.slice(-32);
      });
    }
    let control='',listening;const ready=new Promise(resolve=>{listening=resolve});
    child.stdio[3].on('data',data=>{
      control+=data.toString();if(control.length>4096){fail('CONTROL_LIMIT');return}
      const index=control.indexOf('\n');if(index<0)return;
      try {const v=JSON.parse(control.slice(0,index));if(v.event==='listen'&&v.socket==='http'&&Number.isInteger(v.port)&&v.port>0&&v.port<=65535)listening(v.port);else fail('START_FAILED')}
      catch{fail('START_FAILED')}
    });
    timer=setTimeout(()=>fail('WALL_LIMIT'),POLICY.wallMs);
    let sampling=false;
    poll=setInterval(async()=>{
      if(sampling||job.reason)return;sampling=true;
      try {
        const children=(await readFile(`/proc/${child.pid}/task/${child.pid}/children`,'utf8')).trim().split(/\s+/).filter(Boolean);
        for(const pid of children){
          if(!/^\d+$/.test(pid))throw new Error('RESOURCE_UNAVAILABLE');
          const rss=parseStatus(await readFile(`/proc/${pid}/status`,'utf8'));
          if(job.finishing)return;
          job.rssSamples++;job.peakRssBytes=Math.max(job.peakRssBytes??0,rss);
          // RSS is telemetry only; memory.max remains enforced when this supervisor is stopped.
        }
      }catch(error){if(!job.finishing&&error.code!=='ENOENT'&&child.exitCode===null&&child.signalCode===null)fail('RESOURCE_UNAVAILABLE')}
      finally{sampling=false}
    },POLICY.sampleMs);
    const port=await Promise.race([ready,exited.then(()=>null)]);
    if(port&&!job.reason){
      try {
        const response=await fetch('http://127.0.0.1:'+port,{method:'POST',headers:{authorization:'Bearer '+childKey,'content-type':'application/json'},body:JSON.stringify({code}),signal});
        if(response.status!==200)throw new Error('CHILD_PROTOCOL');
        result=JSON.parse(await readLimited(response.body,POLICY.responseBytes));
        if(typeof result.ok!=='boolean'||typeof result.output!=='string'||Buffer.byteLength(result.output)>POLICY.outputBytes)throw new Error('CHILD_PROTOCOL');
      }catch {job.reason??='WORKER_FAILED';await Promise.race([exited,new Promise(resolve=>setTimeout(resolve,30))])}
    }
    if(!result&&!job.reason)job.reason='WORKER_FAILED';
  } catch(error){job.reason??=error.message==='CANCELLED'?'CANCELLED':'START_FAILED'}
  finally{job.finishing=true;clearTimeout(timer);clearInterval(poll);signal.removeEventListener('abort',abort);kill(job);await exited}
  try {
    const stats=await cgroups.stats(id);
    if(stats?.memoryEvents.oom_kill>0)job.reason='MEMORY_LIMIT';
    else if(job.reason==='WORKER_FAILED'&&(job.exitCode===152||job.exitSignal==='SIGXCPU'))job.reason='CPU_LIMIT';
    job.reason??=result?.ok?'COMPLETED':result?.error??'WORKER_FAILED';
    if(recorded)journal.finish(id,job.reason,{wallMs:Date.now()-job.startedAt,peakRssBytes:job.peakRssBytes,rssSamples:job.rssSamples,
      exitCode:job.exitCode??null,exitSignal:job.exitSignal??null,...stats});
    await cgroups.remove(id);if(dir)await rm(dir,{recursive:true,force:true});journal.prune();
    return job.reason==='COMPLETED' ? result : {ok:false,error:job.reason,output:job.reason==='CODE_ERROR'?result?.output??'':''};
  } catch {unavailable=true;return {ok:false,error:'RECOVERY_REQUIRED',output:''}}
  finally{jobs.delete(id)}
}
const server=createServer(async(req,res)=>{
  if(closing||unavailable)return send(res,503,{error:'EXECUTOR_UNAVAILABLE'});
  if(!authorized(req)){req.resume();return send(res,401,{error:'UNAUTHORIZED'})}
  if(req.method==='GET'&&req.url==='/status')return send(res,200,{active:jobs.size,activeJobs:[...jobs.values()].map(job=>({id:job.id,entered:job.entered===true})),recent:recent(),recovery,policy:POLICY});
  if(req.method!=='POST'||req.url!=='/execute'){req.resume();return send(res,404,{error:'NOT_FOUND'})}
  if(requests>=POLICY.maxRequests||jobs.size>=POLICY.maxActive){req.resume();return send(res,429,{error:'EXECUTOR_BUSY'})}
  if(req.headers['content-type']!=='application/json'){req.resume();return send(res,415,{error:'INVALID_TYPE'})}
  requests++;const abort=new AbortController();res.on('close',()=>{if(!res.writableEnded)abort.abort()});
  try {
    const code=parseExecution(JSON.parse(await readLimited(req,POLICY.codeBytes+4096)));
    if(jobs.size>=POLICY.maxActive)return send(res,429,{error:'EXECUTOR_BUSY'});
    send(res,200,await execute(code,abort.signal));
  }catch{send(res,400,{error:'INVALID_EXECUTION'})}
  finally{requests--}
});
server.maxConnections=16;server.headersTimeout=5000;server.requestTimeout=5000;server.setTimeout(6000);
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>{
  closing=true;server.close();server.closeAllConnections();for(const job of jobs.values()){job.reason??='SHUTDOWN';kill(job)}
});
server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({event:'listen',port:server.address().port})));
