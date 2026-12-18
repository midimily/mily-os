// Isolated network namespace. No systemd in Docker, so service may legitimately be unknown.
import {once} from 'node:events';
import {createServer} from 'node:https';
import {createServer as http} from 'node:http';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';

const [root,base]=process.argv.slice(2);
const {post,guard,validate}=await import(root+'/deploy/e030/agent.mjs');
const {schedule:limited,cycle,serviceUnit}=await import(root+'/deploy/e030/passive.mjs');
const schedule=process.argv[4]==='e031'?(await import(root+'/deploy/e031/continuous.mjs')).continuous:limited;
const {HostReceiver}=await import('/tmp/e030/E029-B/p0/collector/receiver.mjs');
const {HostQueue}=await import(root+'/p0/collector/queue.mjs');
const {validateApplication}=await import(root+'/p0/collector/application-protocol.mjs');
const {sampleHost}=await import(root+'/p0/collector/sample.mjs');
const {sampleService}=await import(root+'/p0/collector/application-sample.mjs');
const scope={businessId:'vite-ai',environment:'production'};
process.umask(0o077);
const receiver=new HostReceiver('receiver.sqlite');
const id='vite-ai-production-a';
const token=receiver.provision({id,...scope,ttlMs:180000});
receiver.configureApplication(id,{serviceUnit,healthProfile:'product-v1',taskKey:'approval-notice',
  ttlMs:180000,heartbeatTtlMs:180000,successTtlMs:3600000,maxBacklog:10,maxPendingAgeSeconds:300});
execFileSync(process.execPath,[base+'/collector.mjs','receive'],{input:token});
const data='/srv/mily-collector-e029/private/current/data';
const lease=new DatabaseSync(data+'/lease.sqlite');
lease.exec('CREATE TABLE mutex(n INTEGER); BEGIN EXCLUSIVE');
const hostQueue=new HostQueue(data+'/queue.sqlite');
const appQueue=new HostQueue(data+'/application-queue.sqlite',validateApplication);
assert.equal(validate(),token);
let productHits=0, posts=0, rounds=0;
const product=http((req,res)=>{productHits++;res.writeHead(503).end();});
const server=createServer({cert:readFileSync('cert'),key:readFileSync('key')},async(req,res)=>{
  assert.equal(req.headers.authorization,'Bearer '+token);
  assert.equal(req.method,'POST');
  assert.equal(req.socket.remoteAddress,'127.0.0.1');
  let bytes='';
  for await(const chunk of req)bytes+=chunk;
  const body=JSON.parse(bytes);
  assert(!bytes.includes(token));
  assert(['/collector/v1/host','/collector/v1/application'].includes(req.url));
  const receipt=req.url.endsWith('host')?receiver.accept(token,body):receiver.acceptApplication(token,body);
  posts++;
  res.writeHead(200).end(JSON.stringify(receipt));
});
try{
  product.listen(3002,'127.0.0.1');await once(product,'listening');
  server.listen(8447,'127.0.0.1');await once(server,'listening');
  const started=performance.now();
  const outcome=await schedule({minutes:15,clock:()=>performance.now(),wait:sleep,stopped:()=>rounds>=2,
    emit:record=>{console.log(record);assert.equal(record.event,'reported');rounds++;},
    tick:()=>cycle({hostQueue,appQueue,guard,sampleHost,sampleService,now:Date.now,
      send:(kind,sample)=>post(token,kind,sample,new AbortController().signal)})});
  const elapsedMs=performance.now()-started;
  assert.equal(outcome,'stopped');
  assert(elapsedMs>=59995);
  assert.equal(productHits,0);
  assert.equal(posts,4);
  assert.equal(hostQueue.status().queued+appQueue.status().queued,0);
  const app=receiver.readApplication(scope);
  assert.equal(app.health,'unknown');
  assert.equal(app.checks[2].sourceReason,'not_configured');
  assert.equal(receiver.read(scope).coverage.fresh,5);
  console.log({elapsedMs,productHits,posts,rounds,service:app.checks[0].status,host:5,
    rss:process.memoryUsage().rss,includesReceiver:true,systemd:'not_checked'});
}finally{server.close();product.close();hostQueue.close();appQueue.close();lease.close();receiver.close();}
