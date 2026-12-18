import {existsSync,lstatSync,readFileSync,realpathSync,statfsSync} from 'node:fs';
import {availableParallelism,loadavg} from 'node:os';
import {isDeepStrictEqual} from 'node:util';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as sleep} from 'node:timers/promises';
import {request} from 'node:https';
import {fileURLToPath} from 'node:url';
import {HostQueue} from '../../p0/collector/queue.mjs';
import {sampleHost} from '../../p0/collector/sample.mjs';
import {sampleService} from '../../p0/collector/application-sample.mjs';
import {validateApplication} from '../../p0/collector/application-protocol.mjs';
import {budget,cycle,pressure,preflightPressure,preflightReport,schedule,serviceUnit,storageReport,windows} from './passive.mjs';

const prefix='/srv/mily-collector-e029/private/current';
const data=prefix+'/data';
const credentialFile=prefix+'/config/installation-token.txt';
const endpoint='https://mily.midimily.com:8447/collector/v1/host';
const emit=record=>console.log(JSON.stringify({monitor:'e030',...record}));
function check(ok){if(!ok)throw Error('preflight');}
function privatePath(path,dir=false){
  const s=lstatSync(path);
  check(realpathSync(path)===path && s.uid===process.getuid() && (s.mode&0o777)===(dir?0o700:0o600)
    && (dir?s.isDirectory():s.isFile()&&s.nlink===1));
  return path;
}
export function validate(){
  check(process.platform==='linux' && process.getuid()!==0 && !existsSync(prefix+'/retired.json'));
  for(const path of [prefix,prefix+'/config',data]) privatePath(path,true);
  const json=path=>JSON.parse(readFileSync(privatePath(prefix+'/'+path),'utf8'));
  check(json('active.json').releaseId==='e021-1796903161458' && json('installation.json').role==='collector');
  check(isDeepStrictEqual(json('config/collector.json'),{endpoint,credentialFile,caFile:null,stateDirectory:data,intervalMs:60000,
    application:{serviceUnit,healthProfile:'product-v1',baseUrl:'http://127.0.0.1:3002',taskKey:'approval-notice',summaryFile:null}}));
  const token=readFileSync(privatePath(credentialFile),'utf8');
  check(/^mi_[A-Za-z0-9_-]{43}$/.test(token));
  // Require both databases from the already commissioned installation. Never initialize a fresh stream here.
  for(const file of ['lease.sqlite','queue.sqlite','application-queue.sqlite']) privatePath(data+'/'+file);
  return token;
}
function snapshot(){
  try{
    const mem=readFileSync('/proc/meminfo','utf8');
    const psi=(name,kind)=>Number(readFileSync('/proc/pressure/'+name,'utf8')
      .match(new RegExp('^'+kind+' avg10=([0-9.]+) ','m'))?.[1]);
    const disk=statfsSync(data);
    const signals={availableKiB:Number(mem.match(/^MemAvailable:\s+(\d+) kB/m)?.[1]),
      totalKiB:Number(mem.match(/^MemTotal:\s+(\d+) kB/m)?.[1]),diskBytes:disk.bavail*disk.bsize,
      inodeFree:disk.ffree/disk.files,cpus:availableParallelism(),load:loadavg()[0],
      cpuSome:psi('cpu','some'),ioFull:psi('io','full'),memFull:psi('memory','full')};
    return {pressure:pressure(signals),storage:storageReport(signals)};
  }catch{return {pressure:'pressure_unknown',storage:storageReport({})};}
}
export function guard(){return snapshot().pressure;}
export function verifyLimits(unit='mily-e030-passive.service'){
  const group=readFileSync('/proc/self/cgroup','utf8').trim().match(/^0::(\/system\.slice\/mily-e03[01]-passive\.service)$/);
  check(group && group[1]==='/system.slice/'+unit);
  const read=name=>readFileSync('/sys/fs/cgroup'+group[1]+'/'+name,'utf8').trim();
  const [quota,period]=read('cpu.max').split(' ').map(Number);
  check(quota>0 && period>0 && quota<=period*.10 && Number(read('memory.max'))<=128*1024**2 &&
    read('memory.swap.max')==='0' && Number(read('pids.max'))<=32);
  const field=(data,name)=>Number(data.split('\n').find(line=>line.startsWith(name+' '))?.split(' ')[1]);
  return ()=>{
    const events=read('memory.events');
    return {elapsedMs:Math.trunc(performance.now()),usageUsec:field(read('cpu.stat'),'usage_usec'),
      memoryBytes:Number(read('memory.current')),inactiveFileBytes:field(read('memory.stat'),'inactive_file'),
      limitEvents:field(events,'max')+field(events,'oom')};
  };
}
export function post(token,kind,sample,signal){
  check(kind==='host' || kind==='application');
  const body=JSON.stringify(sample);
  return new Promise((resolve,reject)=>{
    const req=request(new URL('/collector/v1/'+kind,endpoint),{method:'POST',family:4,agent:false,
      signal:AbortSignal.any([signal,AbortSignal.timeout(5000)]),maxHeaderSize:8192,
      headers:{authorization:'Bearer '+token,'content-type':'application/json','content-length':Buffer.byteLength(body)}},res=>{
      const parts=[];
      let size=0;
      res.on('error',reject);
      res.on('data',part=>{
        if((size+=part.length)>4096)res.destroy(Error('receipt_size'));
        else parts.push(part);
      });
      res.on('end',()=>{
        if(res.statusCode!==200) return reject(Object.assign(Error('rejected'),{status:res.statusCode}));
        try{resolve(JSON.parse(Buffer.concat(parts).toString()));}catch{reject(Error('receipt_format'));}
      });
    });
    req.on('error',reject);
    req.end(body);
  });
}
async function main(){
  process.umask(0o077);
  const [op,...rest]=process.argv.slice(2);
  check(!rest.length && (op==='check'||windows.map(String).includes(op)));
  const token=validate();
  const accounting=verifyLimits();
  if(op==='check'){
    const sample=await preflightPressure(()=>{
      const current=snapshot();
      current.pressure=budget(accounting())||current.pressure;
      return current;
    },sleep,emit);
    const service=sample.pressure?null:await sampleService(serviceUnit);
    const queues=['queue.sqlite','application-queue.sqlite'].map(file=>{
      const db=new DatabaseSync(data+'/'+file,{readOnly:true});
      try{return db.prepare('SELECT paused,dropped,failures,(SELECT count(*) FROM queue) queued FROM state WHERE id=1').get();}
      finally{db.close();}
    });
    const report=preflightReport(sample,service?.state??'not_checked',queues);
    emit(report);
    if(!report.admitted)process.exitCode=2;
    return;
  }
  const stop=new AbortController();
  for(const sig of ['SIGTERM','SIGINT'])process.once(sig,()=>stop.abort());
  const lease=new DatabaseSync(data+'/lease.sqlite');
  let hostQueue,appQueue;
  try{
    lease.exec('BEGIN EXCLUSIVE');
    lease.prepare('SELECT count(*) FROM mutex').get();
    hostQueue=new HostQueue(data+'/queue.sqlite');
    appQueue=new HostQueue(data+'/application-queue.sqlite',validateApplication);
    const result=await schedule({minutes:Number(op),clock:()=>performance.now(),
      emit:event=>emit({...event,...accounting()}),stopped:()=>stop.signal.aborted,
      wait:ms=>sleep(ms,null,{signal:stop.signal}).catch(e=>{if(e.name!=='AbortError')throw e;}),
      tick:()=>{
        const reason=budget(accounting());
        if(reason)return {event:'halt',reason};
        const current=snapshot();
        if(current.pressure==='storage')return {event:'skipped',reason:'storage',storage:current.storage};
        return cycle({guard:()=>current.pressure,hostQueue,appQueue,sampleHost,sampleService,now:Date.now,
          send:(kind,sample)=>post(token,kind,sample,stop.signal)});
      }});
    emit({event:result,host:hostQueue.status(),application:appQueue.status()});
    if(!['ended','stopped'].includes(result))process.exitCode=2;
  }finally{hostQueue?.close();appQueue?.close();lease.close();}
}
if (fileURLToPath(import.meta.url)===process.argv[1]) {
  main().catch(()=>{emit({event:'halt',reason:'check_installation_limits_or_lease'});process.exitCode=1;});
}
