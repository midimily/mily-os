import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {writeFileSync,readFileSync,chmodSync,symlinkSync,rmSync} from 'node:fs';
import {resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {sampleApplication,probeHealth,readTaskSummary} from '../collector/application-sample.mjs';
import {validateApplication} from '../collector/application-protocol.mjs';
import {HostQueue} from '../collector/queue.mjs';
import {transmit,flush} from '../collector/client.mjs';
const execute=promisify(execFile),unit='mily-lab-main.service',key='approval-notice';
export function prepareApplication({node,cli,instance}){
 writeFileSync('application-plan.json',JSON.stringify({installationId:'lab-host',plan:{serviceUnit:unit,healthProfile:'product-v1',taskKey:key,ttlMs:180000,heartbeatTtlMs:180000,successTtlMs:3600000,maxBacklog:10,maxPendingAgeSeconds:60}}));
 execFileSync(node,[cli,'configure-application',instance,resolve('application-plan.json')],{stdio:'pipe'});
}
export async function applicationChecks({test,node,cli,release,instance,config,raw,getKernelPid,report}){
 const path='/monitor/api/businesses/synthetic/test/application',file=resolve('application-task.json');
 let mode='ok',redirectHits=0;
 const http=createServer((req,res)=>{
  if(req.url==='/forbidden'){redirectHits++;res.end('unexpected');return}
  assert.equal(req.method,'GET');assert.ok(['/api/v1/health/live','/api/v1/health/ready'].includes(req.url));
  res.setHeader('Content-Type','application/json');
  if(req.url.endsWith('/live')){res.end(JSON.stringify({status:'ok',service:'product',stage:'lab'}));return}
  if(mode==='timeout')return;
  if(mode==='redirect'){res.writeHead(302,{Location:'/forbidden'});res.end();return}
  if(mode==='permission'){res.writeHead(403);res.end('{}');return}
  if(mode==='failed'){res.writeHead(503);res.end(JSON.stringify({status:'unavailable',database:'not_ready'}));return}
  if(mode==='oversized'){res.end('x'.repeat(4097));return}
  res.end(JSON.stringify(mode==='invalid'?{status:'ok'}:{status:'ok',database:mode==='gateway'?'ready':'business_ready'}));
 });
 await new Promise(r=>http.listen(0,'127.0.0.1',r));
 const application={serviceUnit:unit,healthProfile:'product-v1',taskKey:key,summaryFile:file,baseUrl:`http://127.0.0.1:${http.address().port}`},target={...config,endpoint:new URL('/collector/v1/application',config.endpoint).href};
 const seed=(time=Date.now(),extra={})=>writeFileSync(file,JSON.stringify({schema_version:1,task_key:key,observed_at:time,last_heartbeat_at:time,last_success_at:time,backlog:0,oldest_pending_age_seconds:0,...extra}),{mode:0o600});
 const q=new HostQueue(resolve('application-test-queue.sqlite'),validateApplication);
 const collect=async()=>{const s=await sampleApplication(application),sample=q.enqueue(s.values,s.observed_at);assert.equal((await flush(q,target)).acknowledged,true);return sample};
 try{
  await test('application-plan-empty-coverage-scope-and-live-config-mutation-refused',async()=>{const r=JSON.parse((await raw(path)).text);assert.equal(r.health,'unknown');assert.equal(r.coverage.fresh,0);assert.equal((await raw(path,{cookie:null})).status,401);assert.equal((await raw('/monitor/api/businesses/other/test/application')).status,404);assert.throws(()=>execFileSync(node,[cli,'configure-application',instance,resolve('application-plan.json')],{stdio:'pipe'}))});
  await test('actual-loopback-health-and-task-file-collector-to-https-with-systemd-unavailable-explicit',async()=>{
   seed();
   if(process.platform==='linux'){
    writeFileSync('application-collector-config.json',JSON.stringify({...config,application}));
    const {stdout}=await execute(node,[resolve(release,'collector.mjs'),'once',resolve('application-collector-config.json')],{timeout:15000,maxBuffer:65536});const r=JSON.parse(stdout);assert.equal(r.application.acknowledged,1);assert.equal(r.application.queued,0);
   }else await collect();
   const s=JSON.parse((await raw(path)).text);assert.equal(s.dataMode,'installed_application');assert.equal(s.summaryScope,'configured-application-only');assert.equal(s.health,'unknown');assert.equal(s.coverage.fresh,6);assert.equal(s.checks.find(c=>c.id==='service').status,'unknown');assert.equal(s.checks.find(c=>c.id==='ready').status,'pass');assert.equal(s.checks.find(c=>c.id==='task-success').status,'pass');
   report.applicationCollection={transport:'Actual local HTTP and file reads, then HTTPS commit',sources:'Controlled live/ready server and synthetic single-task summary',production:false,linuxCollectorCli:process.platform==='linux',systemdManagerAvailable:false};
  });
  await test('live-success-cannot-hide-ready-failure-or-task-with-no-success',async()=>{mode='failed';seed(Date.now(),{last_success_at:null});await collect();const s=JSON.parse((await raw(path)).text);assert.equal(s.health,'unavailable');assert.equal(s.checks.find(c=>c.id==='live').status,'pass');assert.equal(s.checks.find(c=>c.id==='ready').status,'fail');assert.equal(s.checks.find(c=>c.id==='task-success').status,'unknown')});
  await test('health-probes-refuse-redirect-permission-false-200-oversize-and-bound-total-time',async()=>{for(const [m,want] of [['gateway','invalid'],['redirect','redirect'],['permission','permission'],['invalid','invalid'],['oversized','too_large'],['timeout','timeout']]){mode=m;const start=Date.now(),r=await probeHealth(application.baseUrl,'ready',application.healthProfile);assert.equal(r.state,'unknown');assert.equal(r.reason,want);assert.ok(Date.now()-start<3500)}assert.equal(redirectHits,0);mode='gateway';assert.equal((await probeHealth(application.baseUrl,'ready','gateway-v1')).state,'pass');mode='ok'});
  await test('missing-private-malformed-task-file-stays-unknown-and-old-summary-does-not-refresh',async()=>{
   seed();chmodSync(file,0);try{assert.equal((await readTaskSummary(file,key)).taskError,'permission')}finally{chmodSync(file,0o600)}
   symlinkSync(file,resolve('application-link.json'));assert.equal((await readTaskSummary(resolve('application-link.json'),key)).taskError,'invalid');rmSync('application-link.json');
   writeFileSync(file,JSON.stringify({task_key:key,password:'synthetic-secret-not-exported'}));await collect();let s=JSON.parse((await raw(path)).text);assert.equal(s.checks.find(c=>c.id==='task-success').status,'unknown');assert.ok(!JSON.stringify(s).includes('synthetic-secret'));
   seed(Date.now()-86400000);await collect();s=JSON.parse((await raw(path)).text);assert.equal(s.checks.find(c=>c.id==='ready').status,'pass');assert.equal(s.checks.find(c=>c.id==='task-success').reason,'expired');
  });
  await test('application-receipt-retry-scope-and-persistence-failure-preserve-data-boundaries',async()=>{
   seed();const measured=await sampleApplication(application),sample=q.enqueue(measured.values,measured.observed_at),db=new DatabaseSync(resolve(instance,'receiver.sqlite'));
   try{db.exec("CREATE TRIGGER app_fail BEFORE INSERT ON application_samples BEGIN SELECT RAISE(ABORT,'test app commit failure'); END");await assert.rejects(transmit(target,sample),e=>e.status===503);assert.equal(q.status().queued,1);db.exec('DROP TRIGGER app_fail');assert.equal((await transmit(target,sample)).status,'stored');assert.equal((await transmit(target,sample)).status,'duplicate');assert.equal((await flush(q,target)).acknowledged,true);await assert.rejects(transmit(target,{...sample,values:{...sample.values,healthProfile:'gateway-v1'}}),e=>e.status===403);await assert.rejects(transmit(target,{...sample,values:{...sample.values,service:{...sample.values.service,unit:'other.service'}}}),e=>e.status===403);await assert.rejects(transmit(target,{...sample,values:{...sample.values,live:{state:'fail',reason:'http_status'}}}),e=>e.status===409)}finally{db.exec('DROP TRIGGER IF EXISTS app_fail');db.close()}
  });
  await test('application-ingest-and-read-continue-during-identity-outage',async()=>{const pid=getKernelPid();process.kill(pid,'SIGSTOP');try{seed();await collect();const s=JSON.parse((await raw(path)).text);assert.equal(s.coverage.fresh,6)}finally{process.kill(pid,'SIGCONT')}});
 }finally{q.close();http.closeAllConnections();await new Promise(r=>http.close(r))}
}
