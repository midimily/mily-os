import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,existsSync,statSync} from 'node:fs';
import {resolve} from 'node:path';
import {request} from 'node:https';
import {DatabaseSync} from 'node:sqlite';
import {prepareApplication} from './application-checks.mjs';
import {HostQueue} from '../collector/queue.mjs';
import {transmit,flush,clientConfig} from '../collector/client.mjs';
const fixtureValues={cpu:0.1,memory:0.2,disk:0.3,inode:0.1,uptime:42};
export function prepareCollector({node,cli,instance,origin}){
 const spec=resolve('installation.json'),credentialFile=resolve('installation-token.txt');
 writeFileSync(spec,JSON.stringify({id:'lab-host',businessId:'synthetic',environment:'test',ttlMs:180000}));
 execFileSync(node,[cli,'install-collector',instance,spec,credentialFile],{stdio:'pipe'});
 assert.equal(statSync(credentialFile).mode&0o077,0);
 assert.throws(()=>execFileSync(node,[cli,'install-collector',instance,spec,credentialFile],{stdio:'pipe'}));
 const c=clientConfig({caFile:resolve('tls-cert.pem'),credentialFile,endpoint:origin+'/collector/v1/host',intervalMs:60000,stateDirectory:resolve('collector-state')});
 prepareApplication({node,cli,instance});
 writeFileSync('collector-config.json',JSON.stringify(c));return c;
}
export async function collectorChecks({test,node,cli,release,instance,raw,origin,ca,getKernelPid,report,config}){
 const path='/monitor/api/businesses/synthetic/test/host';
 const post=(body,headers={})=>new Promise((yes,no)=>{const text=typeof body==='string'?body:JSON.stringify(body),req=request(origin+'/collector/v1/host',{method:'POST',ca,headers:{authorization:'Bearer '+readFileSync(config.credentialFile,'utf8'),'content-type':'application/json','content-length':Buffer.byteLength(text),...headers}},r=>{let text='';r.on('data',b=>text+=b);r.on('end',()=>yes({status:r.statusCode,text}))});req.setTimeout(5000,()=>req.destroy(new Error('timeout')));req.on('error',no);req.end(text)});
 const fixture={schema_version:1,stream_id:'a'.repeat(32),sequence:1,observed_at:Date.now()-60000,values:fixtureValues};
 await test('installed-host-zero-samples-and-unauthorized-scope-stay-unavailable',async()=>{const r=JSON.parse((await raw(path)).text);assert.equal(r.health,'unknown');assert.equal(r.coverage.fresh,0);assert.equal(r.source.state,'enabled');assert.equal((await raw(path,{cookie:null})).status,401);assert.equal((await raw('/monitor/api/businesses/other/test/host')).status,404);assert.throws(()=>execFileSync(node,[cli,'install-collector',instance,resolve('installation.json'),resolve('live-token.txt')],{stdio:'pipe'}));assert.equal(existsSync('live-token.txt'),false)});
 await test('https-ingest-rejects-browser-credentials-scope-injection-and-oversized-body',async()=>{for(const headers of [{authorization:'Bearer browser-token'},{authorization:['Bearer '+readFileSync(config.credentialFile,'utf8'),'Bearer duplicate']},{origin},{cookie:'__Host-mily_monitor=anything'},{'sec-fetch-site':'same-origin'}])assert.ok([401,403].includes((await post(fixture,headers)).status));assert.equal((await post({...fixture,businessId:'other'})).status,400);assert.equal((await post('x'.repeat(4097))).status,400);assert.equal((await post({...fixture,schema_version:2})).status,400)});
 await test(process.platform==='linux'?'linux-real-proc-statfs-sample-https-commit-and-scoped-read':'macos-refuses-linux-collection-and-labels-protocol-fixture',async()=>{
  if(process.platform==='linux'){
   const result=JSON.parse(execFileSync(node,[resolve(release,'collector.mjs'),'once',resolve('collector-config.json')],{encoding:'utf8',stdio:['ignore','pipe','pipe']}));
   assert.equal(result.acknowledged,true);assert.equal(result.queued,0);assert.equal(result.validMetrics,5);
   const h=JSON.parse((await raw(path)).text);assert.equal(h.dataMode,'installed_host');assert.equal(h.summaryScope,'host-only');assert.equal(h.coverage.fresh,5);assert.ok(h.checks.every(c=>Number.isFinite(c.value)));report.realCollection={performed:true,source:'Linux VM /proc and container root filesystem',validMetrics:5,notProduction:true};
  }else{
   assert.throws(()=>execFileSync(node,[resolve(release,'collector.mjs'),'once',resolve('collector-config.json')],{stdio:'pipe'}),e=>e.stderr.toString().includes('Linux collector required'));assert.equal(existsSync(config.stateDirectory),false);
   await transmit(config,{...fixture,stream_id:'b'.repeat(32),observed_at:Date.now()});report.realCollection={performed:false,source:'Explicit synthetic HTTPS protocol fixture; Linux collector refused',notProduction:true};
  }
 });
 await test('lost-receipt-retry-after-queue-reopen-is-idempotent-and-conflicts-refused',async()=>{
  const file=resolve('retry-queue.sqlite');let q=new HostQueue(file);const sample=q.enqueue(fixtureValues,Date.now()-60000);assert.equal((await transmit(config,sample)).status,'stored');q.close();q=new HostQueue(file);
  try{assert.equal(q.status().queued,1);assert.equal((await transmit(config,sample)).status,'duplicate');assert.equal((await flush(q,config)).acknowledged,true);assert.equal(q.status().queued,0);await assert.rejects(transmit(config,{...sample,values:{...sample.values,cpu:0.9}}),e=>e.status===409);const h=JSON.parse((await raw(path)).text);assert.equal(h.coverage.fresh,5);assert.ok(h.checks.every(c=>c.observedAt>sample.observed_at))}finally{q.close()}
 });
 await test('receiver-persistence-failure-withholds-ack-and-retry-commits-once',async()=>{
  const db=new DatabaseSync(resolve(instance,'receiver.sqlite')),sample={...fixture,stream_id:'c'.repeat(32)};
  try{db.exec("CREATE TRIGGER force_receiver_failure BEFORE INSERT ON samples BEGIN SELECT RAISE(ABORT,'test persistence failure'); END");await assert.rejects(transmit(config,sample),e=>e.status===503);assert.equal(db.prepare('SELECT count(*) n FROM samples WHERE stream=?').get(sample.stream_id).n,0);db.exec('DROP TRIGGER force_receiver_failure');assert.equal((await transmit(config,sample)).status,'stored');assert.equal((await transmit(config,sample)).status,'duplicate');assert.equal(db.prepare('SELECT count(*) n FROM samples WHERE stream=?').get(sample.stream_id).n,1)}finally{db.exec('DROP TRIGGER IF EXISTS force_receiver_failure');db.close()}
 });
 await test('kernel-stop-keeps-installation-ingest-and-host-read-working',async()=>{const pid=getKernelPid();process.kill(pid,'SIGSTOP');try{assert.equal((await transmit(config,{...fixture,stream_id:'d'.repeat(32)})).status,'stored');assert.equal((await raw(path)).status,200)}finally{process.kill(pid,'SIGCONT')}});
}
export async function revokedCollectorCheck({test,node,cli,instance,config,raw}){
 await test('live-installation-revocation-pauses-delivery-and-removes-healthy-host-state',async()=>{
  execFileSync(node,[cli,'revoke-collector',instance,'lab-host'],{stdio:'pipe'});const q=new HostQueue(resolve('revoked-queue.sqlite'));
  try{q.enqueue(fixtureValues,Date.now());const r=await flush(q,config);assert.equal(r.status,401);assert.equal(q.status().paused,1);assert.equal(q.status().queued,1);const h=JSON.parse((await raw('/monitor/api/businesses/synthetic/test/host')).text);assert.equal(h.source.state,'revoked');assert.equal(h.health,'unknown');assert.equal(h.coverage.fresh,0);const application=JSON.parse((await raw('/monitor/api/businesses/synthetic/test/application')).text);assert.equal(application.source.state,'revoked');assert.equal(application.health,'unknown');await assert.rejects(transmit({...config,endpoint:new URL('/collector/v1/application',config.endpoint).href},{schema_version:1}),e=>e.status===401)}finally{q.close()}
 });
}
