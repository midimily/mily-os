// Rehearse v1 -> mixed -> v1 against the pinned E030-B web worker on loopback.
// No service credentials, live endpoints, production databases or source edits.
import assert from 'node:assert/strict';
import {execFileSync,fork} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,mkdirSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {request} from 'node:https';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {IdentityStore} from '../../../p0/identity/store.mjs';
import {HostReceiver} from '../../../p0/collector/receiver.mjs';
import {PlatformRegistry} from '../../../p0/platform/registry.mjs';
import {createProposal} from '../../../tools/monitoring-kit/exchange.mjs';
import {matchBatchReceipt} from '../../../tools/monitoring-kit/batch.mjs';
import {readJson,root} from '../../lib/foundation.mjs';
import {prepareWeb} from './loopback.mjs';

process.umask(0o077);
const candidate=process.argv[2]==='--candidate';
assert(process.argv.length===(candidate?3:2));
const signer=candidate?(await import('../e033f/fixture.mjs')).authority():null;
let built,browser,recovery,rotation;
const dir=mkdtempSync(join(realpathSync(tmpdir()),'mily-e033e-'));
const domain='mily.midimily.com',port=8447,origin='https://'+domain+':'+port;
const site={origin,port,listenHost:'127.0.0.1',kernelPort:3011,node:realpathSync(process.execPath),workerd:realpathSync(process.execPath)};
const subject='operator',scope={businessId:'vite-ai',environment:'test'};
const target={...scope,installationId:'trial'};
const wire=name=>readJson('docs/integration/wire/'+name+'.json');
const put=(name,data)=>writeFileSync(join(dir,name),typeof data==='string'?data:JSON.stringify(data),{mode:0o600,flag:'wx'});
let child,identity,registry,receiver,ca;

async function start(version,pilot) {
  const app=join(dir,version);
  if(pilot&&candidate)built??=await (await import('../e033f/build.mjs')).buildApp(app,signer.pem);
  else {mkdirSync(app);prepareWeb(app,pilot);}
  const proc=child=fork(join(app,'server.mjs'),[app],{cwd:dir,execArgv:[],env:{PATH:process.env.PATH,LANG:'C.UTF-8'},
    stdio:['ignore','ignore','inherit','ipc']});
  const start=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('pilot_start_timeout')),10000);
    proc.once('error',e=>{clearTimeout(timer);reject(e);});
    proc.once('exit',()=>{clearTimeout(timer);reject(Error('pilot_worker_exited'));});
    proc.once('message',m=>{clearTimeout(timer);resolve(m);});
  });
  assert.deepEqual(start,{event:'listen',port});
}
async function stop() {
  if(!child||child.exitCode!==null||child.signalCode!==null)return;
  const proc=child,done=once(proc,'exit');
  const timeout=setTimeout(()=>proc.kill('SIGKILL'),5000);
  try {
    proc.kill('SIGTERM');
    const [code]=await done;
    assert.equal(code,0);
  } finally {clearTimeout(timeout);child=null;}
}
function call(path,expected,{token,body,session,headers={}}={}) {
  const data=body===undefined?null:Buffer.from(typeof body==='string'?body:JSON.stringify(body));
  return new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port,servername:domain,ca,rejectUnauthorized:true,agent:false,
      method:data?'POST':'GET',path,headers:{host:domain+':'+port,
        ...(session?{cookie:'__Host-mily_monitor='+session,'sec-fetch-site':'same-origin','x-mily-request':'monitor'}:{}),
        ...(data?{'content-length':data.length,'content-type':'application/json'}:{}),
        ...(token?{authorization:'Bearer '+token}:{}),...headers}},res=>{
      const chunks=[];
      res.on('data',b=>chunks.push(b));
      res.on('error',reject);
      res.on('end',()=>{
        try {
          assert.equal(res.statusCode,expected,path+' HTTP '+res.statusCode);
          assert.equal(res.headers['cache-control'],'no-store');
          const value=Buffer.concat(chunks).toString();
          resolve(value&&res.headers['content-type']?.startsWith('application/json')?JSON.parse(value):value);
        } catch(e){reject(e);}
      });
    });
    req.setTimeout(6000,()=>req.destroy(Error('pilot_request_timeout')));
    req.on('error',reject);
    req.end(data);
  });
}

try {
  put('config.json',site);
  for(const name of ['alpha-key.txt','revocation-key.txt'])put(name,randomBytes(32).toString('hex'));
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-keyout','tls-key.pem','-out','tls-cert.pem','-subj','/CN='+domain,
    '-addext','subjectAltName=DNS:'+domain,'-addext','basicConstraints=critical,CA:FALSE'],{cwd:dir,stdio:'ignore'});
  ca=readFileSync(join(dir,'tls-cert.pem'));
  const lock=new DatabaseSync(join(dir,'activity.sqlite'));
  lock.exec('CREATE TABLE mutex(n INTEGER); INSERT INTO mutex VALUES(1)');
  lock.close();
  identity=new IdentityStore(join(dir,'identity.sqlite'));
  const scopes=[scope,{...scope,environment:'production'}];
  identity.enroll({subjects:[subject,'other'],businesses:scopes.map(s=>({id:s.businessId,name:'微搭AI',environment:s.environment})),
    grants:[subject,'other'].flatMap(subject=>scopes.map(s=>({subject,...s})))});
  const login=id=>identity.redeem(identity.issue(id,id+':'+randomBytes(32).toString('base64'))).token;
  const session=login(subject),other=login('other');
  receiver=new HostReceiver(join(dir,'receiver.sqlite'));
  const config=readJson('config/products/vite-ai.plan.json').candidate;
  const token=receiver.provision({id:'baseline',...scope,ttlMs:config.host.ttlMs});
  const {taskKey,serviceUnit,healthProfile}=config.application;
  receiver.configureApplication('baseline',{taskKey,serviceUnit,healthProfile,...config.policy});
  if(candidate) mkdirSync(join(dir,'resources'));
  registry=new PlatformRegistry(join(dir,candidate?'resources/platform.sqlite':'pilot.sqlite'));
  const keys=registry.enroll({...target,ttlMs:180000,maxSeries:8,maxDailyPoints:2000,
    sources:[{resource:taskKey,alias:'approval_summary',template:'task.v1',minimumSeconds:60},
      {resource:taskKey,alias:'notification_windows',template:'ratio.v1',minimumSeconds:900}]});
  if(!candidate)put('pilot.json',{scope:target,bindings:[{subject,...target,resources:[taskKey],reader:keys.reader}]});
  const proposal=createProposal('test','-',join(root,'docs/integration/examples/vite-ai.manifest.json'));
  const pending=registry.propose(keys.publisher,proposal);
  const plan=registry.decide(keys.reviewer,pending.manifest_sha256,'approve');
  if(candidate)put('resources/activation.json',signer.issue({scope:target,keys,subject,resources:[taskKey],plan}));

  const prefix='/monitor/api/businesses/vite-ai/test/',v2='/collector/v2/batches',active='/v2/plans/active';
  const resources=prefix+'resources',overview=()=>call(prefix+'overview',200,{session});
  const coverage=[];
  async function check(expected,health='unknown') {
    const v=await overview();
    assert.equal(v.coverage.fresh,expected);
    assert.equal(v.coverage.applicable,12);
    assert.equal(v.health,health);
    coverage.push([expected,health]);
  }
  const host=wire('host'),app=wire('application'),task=app.values.task;
  const missing={state:'unknown',reason:'not_configured'},pass={state:'pass',reason:'ok'};
  const sendApp=async()=>{
    app.observed_at=Date.now();
    const ack=await call('/collector/v1/application',200,{token,body:app});
    assert.deepEqual(ack,{stream_id:app.stream_id,sequence:app.sequence,status:'stored'});
    app.sequence++;
  };
  await start('baseline',false);
  host.observed_at=Date.now();
  assert.equal((await call('/collector/v1/host',200,{token,body:host})).status,'stored');
  Object.assign(app.values,{task:null,taskError:'not_configured',live:missing,ready:missing});
  await sendApp();
  await check(6);
  await call(v2,400,{token:keys.collector,body:wire('batch')});
  await stop();
  await start('mixed',true);
  await check(6);
  app.values.live=pass;
  await sendApp();
  await check(7);
  app.values.ready=pass;
  await sendApp();
  await check(8);
  task.observed_at=task.last_heartbeat_at=Date.now();
  Object.assign(app.values,{task,taskError:'ok'});
  await sendApp();
  await check(11);
  task.observed_at=task.last_success_at=Date.now();
  await sendApp();
  await check(12,'healthy');
  app.values.ready={state:'fail',reason:'http_status'};
  await sendApp();
  await check(12,'unavailable');

  let collector=keys.collector;
  const receipt=await call(active,200,{token:collector});
  assert.deepEqual(receipt,plan);
  const batch=wire('batch');
  batch.plan_revision=receipt.plan_revision;
  const [t,r]=batch.events.map(e=>e.sample);
  t.observed_at=t.last_heartbeat_at=r.observed_at=r.window_end=Date.now();
  r.window_start=r.window_end-900000;
  await call(v2,401,{token,body:batch});
  await call(v2,candidate?401:403,{token:keys.publisher,body:batch});
  await call(v2,403,{token:collector,body:batch,session});
  await call(v2,409,{token:collector,body:{...batch,plan_revision:'b'.repeat(64)}});
  await call(v2,candidate?413:400,{token:collector,body:' '.repeat(8193)});
  await call('/v2/changes',400,{token:keys.publisher,body:proposal});
  await call('/collector/v1/application',400,{token,body:' '.repeat(4097)});
  const padded=JSON.stringify(batch).padEnd(8192);
  for(const status of ['stored','duplicate']){
    const ack=await call(v2,200,{token:collector,body:padded});
    matchBatchReceipt(batch,ack);
    assert.equal(ack.status,status);
  }
  await call(resources,403,{session:other});
  await call(resources,403,{token:keys.reader});
  const snapshot=await call(resources,200,{session});
  const html=candidate?JSON.stringify(snapshot):snapshot;
  if(candidate)assert.equal(snapshot.checks.find(row=>row.template==='ratio.v1').value.ratio,0.85);
  else assert.match(html,/85\.00%/);
  assert.match(html,/approval_delivery/);
  assert(!html.includes(collector)&&!html.includes(keys.reader));
  await check(12,'unavailable');
  const revokeReader=()=>registry.revoke(target.installationId,'reader');
  if(candidate) {
    const {snapshotPlatform,restorePlatform}=await import('../../../p0/platform/recovery.mjs');
    const saved=await snapshotPlatform(join(dir,'resources/platform.sqlite'),dir);
    const restored=await restorePlatform(saved.dir,saved.pin,dir);
    const copy=new PlatformRegistry(join(restored.dir,'platform.sqlite'));
    try {
      assert.equal(restored.grants,0);
      assert.throws(()=>copy.read(keys.reader),/unauthorized/);
      assert.throws(()=>copy.accept(collector,batch),/unauthorized/);
      const issue=role=>copy.issue(target.installationId,role,{action:'grant',
        generation:copy.grantHistory(target.installationId,role)[0].generation});
      const dashboard=copy.dashboard(issue('reader'),snapshot.evaluatedAt);
      assert.equal(dashboard.planRevision,snapshot.planRevision);
      assert.deepEqual(dashboard.checks,snapshot.checks);
      assert.equal(copy.accept(issue('collector'),batch).status,'duplicate');
      recovery={v2:restored.restore,priorKeysDenied:true,checks:dashboard.checks.length,replay:'duplicate'};
    } finally {copy.close();}
    const rotate=role=>registry.issue(target.installationId,role,{action:'rotate',ttlMs:120000,
      generation:registry.grantHistory(target.installationId,role)[0].generation});
    const next={reader:rotate('reader'),collector:rotate('collector')};
    await call(active,401,{token:collector});
    await call(active,401,{token:next.collector});
    await call(resources,403,{session});
    await check(12,'unavailable');
    await stop();
    put('resources/next.json',signer.issue({scope:target,keys:next,subject,resources:[taskKey],plan}));
    renameSync(join(dir,'resources/next.json'),join(dir,'resources/activation.json'));
    await start('mixed',true);
    await call(active,401,{token:collector});
    collector=next.collector;
    assert.deepEqual(await call(active,200,{token:collector}),plan);
    assert.equal((await call(v2,200,{token:collector,body:batch})).status,'duplicate');
    const refreshed=await call(resources,200,{session});
    assert.equal(refreshed.authorizationExpiresAt,registry.grantHistory(target.installationId,'reader')[0].expires);
    assert.deepEqual(refreshed.checks,snapshot.checks);
    rotation={oldDenied:true,newRequiredApproval:true,readerDeadline:true,priorEvidence:true};
    browser=await (await import('../e033f/browser.mjs')).browserRun({ca,origin,session,other,expire:revokeReader});
  }
  else revokeReader();
  registry.revoke(target.installationId,'collector');
  await call(v2,401,{token:collector,body:batch});
  await call(resources,candidate?403:401,{session});
  await stop();

  await start('rollback',false);
  await call(v2,400,{token:collector,body:batch});
  await call(resources,404,{session});
  await check(12,'unavailable');
  app.values.ready=pass;
  await sendApp();
  await check(12,'healthy');
  await stop();
  console.log(JSON.stringify({test:candidate?'E033-F':'E033-E',web:built?.buildId??'E030-B',browser,transport:'loopback_https',synthetic:true,
    coverage,recovery,rotation,activeMatched:true,duplicateMatched:true,readerRevoked:true,collectorRevoked:true,
    v1RollbackReadAndWrite:true,production:false,capacityValidated:false}));
} finally {
  try {await stop();} finally {
    registry?.close();receiver?.close();identity?.close();
    rmSync(dir,{recursive:true,force:true});
  }
}
