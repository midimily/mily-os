import {request} from 'node:http';
import {execFile} from 'node:child_process';
import {open,realpath} from 'node:fs/promises';
import {constants} from 'node:fs';
import {resolve} from 'node:path';
import {exact,serviceUnit,taskKey,validateTask,healthProfiles} from './application-protocol.mjs';
const unknown=reason=>({state:'unknown',reason});
export function applicationConfig(c){
 if(!exact(c,['serviceUnit','healthProfile','baseUrl','taskKey','summaryFile'])||(c.serviceUnit!==null&&!serviceUnit(c.serviceUnit))||!taskKey(c.taskKey)||!healthProfiles.includes(c.healthProfile))throw new Error('Invalid application config');
 if(c.baseUrl!==null){const u=new URL(c.baseUrl);if(u.origin!==c.baseUrl||u.protocol!=='http:'||u.hostname!=='127.0.0.1'||!u.port||Number(u.port)<1024||u.username||u.password)throw new Error('Fixed unprivileged IPv4 loopback HTTP origin required')}
 if(c.summaryFile!==null&&(typeof c.summaryFile!=='string'||resolve(c.summaryFile)!==c.summaryFile||!c.summaryFile.endsWith('.json')))throw new Error('Absolute JSON summary file required');return c;
}
export const systemdArgs=unit=>{if(!serviceUnit(unit))throw new Error('Invalid service unit');return['show','--no-pager','--property=LoadState,ActiveState,SubState,NRestarts','--',unit]};
export function parseSystemd(text,unit){
 const p={};for(const line of text.trim().split('\n')){const m=/^(LoadState|ActiveState|SubState|NRestarts)=([^\r\n]*)$/.exec(line);if(!m||Object.hasOwn(p,m[1]))return{unit,...unknown('invalid'),restarts:null};p[m[1]]=m[2]}
 if(Object.keys(p).length!==4)return{unit,...unknown('invalid'),restarts:null};
 if(p.LoadState==='not-found')return{unit,...unknown('not_found'),restarts:null};
 if(p.LoadState!=='loaded'||!/^\d+$/.test(p.NRestarts)||!Number.isSafeInteger(Number(p.NRestarts)))return{unit,...unknown('invalid'),restarts:null};
 const state=p.ActiveState==='active'&&p.SubState==='running'?'pass':['inactive','failed'].includes(p.ActiveState)?'fail':'unknown';
 return{unit,state,reason:state==='unknown'?'unavailable':'ok',restarts:Number(p.NRestarts)};
}
export async function sampleService(unit){
 if(unit===null)return{unit,...unknown('not_configured'),restarts:null};
 if(process.platform!=='linux')return{unit,...unknown('unsupported'),restarts:null};
 return new Promise(yes=>execFile('/usr/bin/systemctl',systemdArgs(unit),{encoding:'utf8',timeout:2000,killSignal:'SIGKILL',maxBuffer:16384,env:{PATH:'/usr/bin:/bin',LANG:'C',SYSTEMD_PAGER:'cat',SYSTEMD_COLORS:'0'}},(e,out)=>yes(e?{unit,...unknown(e.killed?'timeout':e.code==='EACCES'?'permission':e.code==='ENOENT'?'unsupported':'unavailable'),restarts:null}:parseSystemd(out,unit))));
}
export function probeHealth(baseUrl,kind,healthProfile){
 if(baseUrl===null)return Promise.resolve(unknown('not_configured'));
 applicationConfig({baseUrl,healthProfile,serviceUnit:null,taskKey:'check',summaryFile:null});if(!['live','ready'].includes(kind))throw new Error('Unknown health probe');
 return new Promise(yes=>{
  let finished=false,timer;const finish=value=>{if(finished)return;finished=true;clearTimeout(timer);yes(value)};
  const req=request(baseUrl+'/api/v1/health/'+kind,{method:'GET',agent:false,headers:{accept:'application/json'},maxHeaderSize:8192},res=>{
   let bytes=0,parts=[];res.on('data',chunk=>{bytes+=chunk.length;if(bytes>4096){finish(unknown('too_large'));res.destroy();return}parts.push(chunk)});
   res.on('error',()=>finish(unknown('unavailable')));res.on('end',()=>{
    if(res.statusCode>=300&&res.statusCode<400){finish(unknown('redirect'));return}
    if(res.statusCode===401||res.statusCode===403){finish(unknown('permission'));return}
    if(res.statusCode!==200){finish({state:'fail',reason:'http_status'});return}
    if(!/^application\/json(?:\s*;|$)/i.test(res.headers['content-type']??'')||res.headers['content-encoding']){finish(unknown('invalid'));return}
    try{const v=JSON.parse(Buffer.concat(parts));if(!v||v.status!=='ok'||(kind==='live'&&healthProfile==='product-v1'&&v.service!=='product')||(kind==='ready'&&v.database!==(healthProfile==='product-v1'?'business_ready':'ready'))){finish(unknown('invalid'));return}finish({state:'pass',reason:'ok'})}catch{finish(unknown('invalid'))}
   });
  });timer=setTimeout(()=>{finish(unknown('timeout'));req.destroy()},2000);req.on('error',()=>finish(unknown('unavailable')));req.end();
 });
}
export async function readTaskSummary(path,key){
 if(path===null)return{task:null,taskError:'not_configured'};let fd;
 try{
  if(await realpath(path)!==path)throw new Error('symlink');
  fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);const st=await fd.stat();if(!st.isFile()||st.size>4096)throw new Error('invalid');
  const buffer=Buffer.alloc(4097),{bytesRead}=await fd.read(buffer,0,buffer.length,0);if(bytesRead>4096)throw new Error('invalid');const task=validateTask(JSON.parse(buffer.subarray(0,bytesRead)));if(task.task_key!==key)throw new Error('wrong task');return{task,taskError:'ok'};
 }catch(e){return{task:null,taskError:e.code==='ENOENT'?'not_found':['EACCES','EPERM'].includes(e.code)?'permission':'invalid'}}finally{await fd?.close()}
}
export async function sampleApplication(config){
 const c=applicationConfig(config);const [service,live,ready,task]=await Promise.all([sampleService(c.serviceUnit),probeHealth(c.baseUrl,'live',c.healthProfile),probeHealth(c.baseUrl,'ready',c.healthProfile),readTaskSummary(c.summaryFile,c.taskKey)]);
 return{observed_at:Date.now(),values:{healthProfile:c.healthProfile,service,live,ready,...task}};
}
