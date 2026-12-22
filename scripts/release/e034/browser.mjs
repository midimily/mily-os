// Run the exact signed mily-os application locally, using a disposable identity and empty databases.
import assert from 'node:assert/strict';
import {execFileSync,fork} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,mkdirSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {request} from 'node:https';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {IdentityStore} from '../../../p0/identity/store.mjs';
import {HostReceiver} from '../../../p0/collector/receiver.mjs';
import {PlatformRegistry} from '../../../p0/platform/registry.mjs';
import {hash,verifyRelease} from '../../../p0/alpha/release.mjs';
import {browserRun} from '../e033f/browser.mjs';
import {readJson,root} from '../../lib/foundation.mjs';

process.umask(0o077);
const lab=process.argv[2]==='--e039-loopback';
const folder=lab?null:realpathSync(process.argv[2]);
const edition=folder?.endsWith('/e050-platform')?'E050':folder?.endsWith('/e049-platform')?'E049':folder?.endsWith('/e048-platform')?'E048':folder?.endsWith('/e047-platform')?'E047':folder?.endsWith('/e045-platform')?'E045':'E042';
let index,app;
if(!lab) {
  app=join(folder,process.argv[3]==='--business-v1'?'E038/app':edition+'/app');
  execFileSync('bash',[join(folder,'field.sh'),'verify'],{stdio:'inherit'});
  index=JSON.parse(readFileSync(join(folder,'release-index.json')));
  assert.equal(hash(join(app,'release.json')),index.application);
  verifyRelease(app);
}
const dir=mkdtempSync(join(realpathSync(tmpdir()),'mily-e034-'));
const domain='mily.midimily.com',port=8447,origin='https://'+domain+':'+port;
const site={origin,port,listenHost:'127.0.0.1',kernelPort:3011,node:realpathSync(process.execPath),workerd:realpathSync(process.execPath)};
const subject='operator',scope={businessId:'vite-ai',environment:'test'};
const wire=name=>readJson('docs/integration/wire/'+name+'.json');
const put=(name,data)=>writeFileSync(join(dir,name),typeof data==='string'?data:JSON.stringify(data),{mode:0o600,flag:'wx'});
let child,identity,registry,receiver,ca;

async function start() {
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

async function run() {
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
  const installation=process.argv[3]==='--business-v1'?'vite-ai-production-a':'baseline';
  const v1=receiver.provision({id:installation,...scopes[1],ttlMs:config.host.ttlMs});
  const {taskKey,serviceUnit,healthProfile}=config.application;
  receiver.configureApplication(installation,{taskKey,serviceUnit,healthProfile,...config.policy});
  const observed_at=Date.now();
  receiver.accept(v1,{...wire('host'),observed_at});
  const application=wire('application');
  receiver.acceptApplication(v1,{...application,observed_at,
    values:{...application.values,task:null,taskError:'not_configured'}});
  if(lab){
    const {build,exercise}=await import('../e039/browser.mjs');
    const context=await build(dir);
    app=context.app;
    return exercise({context,call,start,stop,session,other,origin,ca,wire,v1});
  }

  if(process.argv[3]==='--business-v1'){
    const {exerciseBusiness}=await import('../e039/business.mjs');
    await start();
    return exerciseBusiness({dir,call,origin,ca,session,wire,v1,releaseId:index.releaseId});
  }
  const checkRoute=async expected=>{
    const code=execFileSync('curl',['-q','--noproxy','*','--resolve',domain+':8447:127.0.0.1',
      '--cacert',join(dir,'tls-cert.pem'),'-sS','--max-time','10','-o','/dev/null','-w','%{http_code}',
      origin+'/v2/plans/active'],{encoding:'utf8'});
    assert.equal(code,expected);
  };
  await start();
  await checkRoute('403');
  const billing='/monitor/api/platform/ai-usage';
  await call(billing,403);
  await call(billing,401,{headers:{'sec-fetch-site':'same-origin','x-mily-request':'monitor'}});
  await call(billing,404,{session:other});
  assert.deepEqual(await call(billing,200,{session}),{state:'unavailable'});
  const prod='/monitor/api/businesses/vite-ai/production/diagnostics';
  const test='/monitor/api/businesses/vite-ai/test/diagnostics';
  assert.equal((await call(test,200,{session})).extension,null);
  await call('/monitor/api/businesses/other/test/diagnostics',404,{session});
  await call('/collector/v1/host',401,{token:'mi_'+'X'.repeat(43),body:{}});
  const first=await call(prod,200,{session});
  assert.equal(first.streams[0].lastRejection,null);
  assert.equal(first.coverage.fresh,7);
  await call('/collector/v1/host',400,{token:v1,body:{}});
  assert.equal((await call(prod,200,{session})).streams[0].lastRejection.status,400);
  await stop();
  const issuance=join(dir,'issuance'),resources=join(dir,'resources');
  for(const path of [issuance,resources])mkdirSync(path);
  const input=execFileSync(process.execPath,[join(folder,'issue.mjs'),join(root,'.local/e034-owner'),issuance,index.operatorKey]);
  execFileSync(process.execPath,[join(folder,edition+'/control.mjs'),'authorize-test',resources],{input});
  registry=new PlatformRegistry(join(resources,'platform.sqlite'));
  const token=readFileSync(join(issuance,'collector-token'),'utf8');
  await start();
  await checkRoute('401');
  const receipt=await call('/v2/plans/active',200,{token});
  assert.equal((await call(test,200,{session:other})).extension,null);
  assert.equal((await call(prod,200,{session})).extension,null);
  assert.ok((await call(test,200,{session})).extension.series.every(c=>c.state==='awaiting_first'));
  await call('/collector/v2/batches',400,{token,body:'{'});
  assert.equal(receipt.plan_revision,index.plan);
  const batch=wire('batch');
  batch.plan_revision=receipt.plan_revision;
  const [t,r]=batch.events.map(e=>e.sample);
  t.observed_at=t.last_heartbeat_at=r.observed_at=r.window_end=Date.now();
  r.window_start=r.window_end-900000;
  const ack=await call('/collector/v2/batches',200,{token,body:batch});
  assert.equal(ack.status,'stored');
  const diag=(await call(test,200,{session})).extension;
  assert.equal(diag.lastRejection.status,400);
  assert.equal(diag.utcPoints.used,2);
  assert.ok(diag.series.every(c=>c.receivedAt&&!Object.hasOwn(c,'value')));
  const hostRoute='/monitor/api/businesses/vite-ai/production/trends/';
  const testRoute='/monitor/api/businesses/vite-ai/test/trends/';
  await call(hostRoute+'1h',403);
  await call(hostRoute+'1h',401,{headers:{'sec-fetch-site':'same-origin','x-mily-request':'monitor'}});
  await call(hostRoute+'2h',404,{session});
  await call('/monitor/api/businesses/other/test/trends/1h',404,{session});
  const stamp=Date.now();
  for(let i=0;i<58;i++) {
    if(i>=21&&i<=23)continue;
    const item=wire('host');
    item.sequence=2+i;
    item.observed_at=stamp-(57-i)*60000;
    item.values.cpu=(i===37?.88:.22+.12*Math.sin(i/3)+.07*Math.sin(i/1.1));
    item.values.memory=.42+i/700;
    item.values.disk=.74+i/1100;
    assert.equal((await call('/collector/v1/host',200,{token:v1,body:item})).status,'stored');
    if(!i)assert.equal((await call('/collector/v1/host',200,{token:v1,body:item})).status,'duplicate');
  }
  await stop();
  await start();
  for(const window of ['1h','24h','7d']) {
    const view=await call(hostRoute+window,200,{session});
    assert.equal(view.groups.length,3);
    assert.equal(view.groups[0].series[0].points.reduce((n,p)=>n+(p?.count??0),0),55);
    assert.equal((await call(testRoute+window,200,{session:other})).groups.length,0);
    const allowed=await call(testRoute+window,200,{session});
    const ratio=allowed.groups.flatMap(g=>g.series).find(s=>s.id==='ratio');
    assert.deepEqual(ratio.points.filter(Boolean).map(p=>p.value),[.85]);
  }
  const browser=await browserRun({ca,origin,session,other,output:join(root,'.local/'+edition.toLowerCase()),release:index,
    expire:()=>registry.revoke('vite-ai-test-e034','reader')});
  assert.equal((await call(test,200,{session})).extension,null);
  assert.equal((await call(testRoute+'1h',200,{session})).groups.length,0);
  console.log(JSON.stringify({release:index.releaseId,browser,trends:true}));
}

try {
  await run();
} finally {
  try {await stop();}
  finally {
    registry?.close();receiver?.close();identity?.close();
    rmSync(dir,{recursive:true,force:true});
  }
}
