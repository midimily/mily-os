import {request} from 'node:https';
import {readFileSync,lstatSync,mkdirSync,realpathSync} from 'node:fs';
import {resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {HostQueue} from './queue.mjs';
import {validateApplication} from './application-protocol.mjs';
import {applicationConfig,sampleApplication} from './application-sample.mjs';
import {sampleHost} from './sample.mjs';
export function clientConfig(c){
 if(!c||!['caFile,credentialFile,endpoint,intervalMs,stateDirectory','application,caFile,credentialFile,endpoint,intervalMs,stateDirectory'].includes(Object.keys(c).sort().join()))throw new Error('Invalid collector config');
 if(Object.hasOwn(c,'application'))applicationConfig(c.application);
 const url=new URL(c.endpoint);if(url.protocol!=='https:'||url.pathname!=='/collector/v1/host'||url.search||url.hash||url.username||url.password)throw new Error('Fixed HTTPS collector endpoint required');
 if(!Number.isSafeInteger(c.intervalMs)||c.intervalMs<1000||c.intervalMs>3600000)throw new Error('Invalid collection interval');
 for(const p of [c.credentialFile,...(c.caFile?[c.caFile]:[])])if(typeof p!=='string'||resolve(p)!==p||realpathSync(p)!==p||!lstatSync(p).isFile())throw new Error('Regular absolute input file required');
 if((lstatSync(c.credentialFile).mode&0o077)!==0)throw new Error('Credential file permissions too broad');
 if(typeof c.stateDirectory!=='string'||resolve(c.stateDirectory)!==c.stateDirectory)throw new Error('Absolute collector state required');return c;
}
export function transmit(config,sample){
 const credential=readFileSync(config.credentialFile,'utf8').trim();if(!/^mi_[A-Za-z0-9_-]{43}$/.test(credential))throw new Error('Invalid installation credential');
 const body=JSON.stringify(sample);
 return new Promise((yes,no)=>{
  const req=request(config.endpoint,{method:'POST',...(config.caFile?{ca:readFileSync(config.caFile)}:{}),headers:{authorization:`Bearer ${credential}`,'content-type':'application/json','content-length':Buffer.byteLength(body)}},r=>{
   let bytes=0,chunks=[];r.on('data',b=>{bytes+=b.length;if(bytes>4096){req.destroy(new Error('Receipt too large'));return}chunks.push(b)});
   r.on('end',()=>{if(r.statusCode!==200){const e=new Error('Report not acknowledged');e.status=r.statusCode;no(e);return}try{yes(JSON.parse(Buffer.concat(chunks).toString()))}catch{no(new Error('Invalid receipt'))}});r.on('error',no);
  });req.setTimeout(5000,()=>req.destroy(new Error('Report timeout')));req.on('error',no);req.end(body);
 });
}
/** One bounded queue drain per cycle; receipt contents never select a new destination or execute code. */
export async function flush(queue,config){const next=queue.next();if(!next)return{attempted:false};try{queue.acknowledge(await transmit(config,next));return{attempted:true,acknowledged:true}}catch(e){queue.failed(e.status);return{attempted:true,acknowledged:false,status:e.status??503}}}
export async function runCollector(c,once=false){
 process.umask(0o077);clientConfig(c);if(process.platform!=='linux')throw new Error('Linux collector required');
 mkdirSync(c.stateDirectory,{recursive:true,mode:0o700});if(realpathSync(c.stateDirectory)!==c.stateDirectory||(lstatSync(c.stateDirectory).mode&0o077)!==0)throw new Error('Private collector state directory required');
 const lease=new DatabaseSync(resolve(c.stateDirectory,'lease.sqlite'));let queue,applicationQueue;
 try{lease.exec('CREATE TABLE IF NOT EXISTS mutex(n INTEGER); BEGIN EXCLUSIVE');lease.prepare('SELECT count(*) FROM mutex').get();queue=new HostQueue(resolve(c.stateDirectory,'queue.sqlite'));if(c.application)applicationQueue=new HostQueue(resolve(c.stateDirectory,'application-queue.sqlite'),validateApplication);
  const stop=new AbortController();for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>stop.abort());
  do{
   const sample=await sampleHost();queue.enqueue(sample.values,sample.observed_at);let result={attempted:false},reportsAcknowledged=0;for(let n=0;n<4;n++){const r=await flush(queue,c);if(!r.attempted)break;result=r;if(!r.acknowledged)break;reportsAcknowledged++}
   let application;if(applicationQueue){const measured=await sampleApplication(c.application);applicationQueue.enqueue(measured.values,measured.observed_at);let acknowledged=0;for(let n=0;n<4;n++){const r=await flush(applicationQueue,{...c,endpoint:new URL('/collector/v1/application',c.endpoint).href});if(!r.acknowledged)break;acknowledged++}application={acknowledged,...applicationQueue.status()}}
   process.stdout.write(JSON.stringify({event:'collector_cycle',...result,...(application?{application}:{}),reportsAcknowledged,...queue.status(),validMetrics:Object.values(sample.values).filter(v=>v!==null).length})+'\n');
   if(once||stop.signal.aborted)break;try{await delay(c.intervalMs,undefined,{signal:stop.signal})}catch{}
  }while(!stop.signal.aborted);
 }finally{queue?.close();applicationQueue?.close();lease.close()}
}
