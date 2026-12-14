import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,realpathSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {IdentityStore} from '../p0/identity/store.mjs';
import {MonitoringStore} from '../p0/identity/monitoring-store.mjs';
import {HostReceiver} from '../p0/collector/receiver.mjs';
import {PROFILE,FEATURES,files,hash,lock} from '../p0/alpha/release.mjs';
import {child,stop,serve} from '../p0/alpha/lifecycle.mjs';

const pause=ms=>new Promise(yes=>setTimeout(yes,ms));
// Real process boundary fixtures. These do not run workerd, HTTPS or production
// identity logic, and do not replace the separately recorded integration suite.
function workspace(t){const dir=realpathSync(mkdtempSync(resolve(tmpdir(),'mily-startup-')));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir}
function base(t){
 const dir=workspace(t),instance=resolve(dir,'instance'),release=resolve(dir,'release');mkdirSync(instance,{mode:0o700});mkdirSync(release);
 const configuration={node:realpathSync(process.execPath),workerd:realpathSync(process.execPath),listenHost:'127.0.0.1',origin:'https://127.0.0.1:18443',port:18443,kernelPort:13011};
 writeFileSync(resolve(instance,'config.json'),JSON.stringify(configuration));return {dir,instance,release,configuration};
}
function gone(entry){assert.throws(()=>process.kill(entry.proc.pid,0),{code:'ESRCH'})}
async function waitFile(path,pending){
 let error,finished=false;pending?.then(()=>{finished=true},e=>{error=e;finished=true});
 const end=Date.now()+8000;while(!existsSync(path)){if(error)throw error;if(finished)throw Error('Operation ended before fixture boundary');if(Date.now()>=end)throw Error('Fixture startup timed out');await pause(10)}
}

test('a real child startup deadline has a safe code and finite forced cleanup',async t=>{
 const f=base(t);writeFileSync(resolve(f.release,'stalled.mjs'),"import {writeFileSync} from 'node:fs';process.on('SIGTERM',()=>{});writeFileSync('started','yes');setInterval(()=>{},1000);\n");
 const entry=child(f.instance,f.release,'stalled.mjs',[],{timeoutMs:1000}),started=Date.now();
 try{
  await waitFile(resolve(f.instance,'started'),entry.ready);
  await assert.rejects(entry.ready,e=>{assert.equal(e.code,'startup_timeout');assert.equal(e.message,'Service startup timeout');return true});
 }finally{await stop(entry)}
 gone(entry);assert.equal(entry.proc.signalCode,'SIGKILL');assert.ok(Date.now()-started<6500,'Child cleanup exceeded its finite deadline');
});
test('a real spawn refusal has a safe code and stop does not await a nonexistent PID',async t=>{
 const f=base(t),notExecutable=resolve(f.dir,'not-executable');writeFileSync(notExecutable,'fixture-secret-token',{mode:0o600});
 writeFileSync(resolve(f.instance,'config.json'),JSON.stringify({...f.configuration,node:notExecutable}));
 const entry=child(f.instance,f.release,'missing.mjs');
 await assert.rejects(entry.ready,e=>{assert.equal(e.code,'spawn_error');assert.equal(e.message,'Service start failed');assert.ok(!String(e).includes('fixture-secret-token'));return true});
 assert.equal(entry.proc.pid,undefined);const started=Date.now();await stop(entry);assert.ok(Date.now()-started<1000);
});
test('a child exiting before readiness reports process_exit without forwarding stderr',async t=>{
 const f=base(t);writeFileSync(resolve(f.release,'early.mjs'),"process.stderr.write('fixture-secret-token\\n');process.exit(9);\n");
 const entry=child(f.instance,f.release,'early.mjs');
 await assert.rejects(entry.ready,e=>{assert.equal(e.code,'process_exit');assert.equal(e.message,'Service exited before ready');assert.ok(!String(e).includes('fixture-secret-token'));return true});
 await stop(entry);gone(entry);assert.equal(entry.failureReason,'process_exit');
});
test('child startup timeout overrides can shorten but never remove the production deadline',t=>{
 const f=base(t);for(const timeoutMs of [0,-1,10001,Infinity,1.5])assert.throws(()=>child(f.instance,f.release,'none.mjs',[],{timeoutMs}),/between 1 and 10000/);
});

function serviceFixture(t,mode='serial'){
 const f=base(t);mkdirSync(resolve(f.instance,'state'));mkdirSync(resolve(f.release,'bundle'));
 for(const n of ['cli.mjs','collector.mjs','password.mjs','workshop.capnp','bootstrap.capnp','app.js','index.html','style.css','bundle/server.js'])writeFileSync(resolve(f.release,n),'process-boundary fixture\n');
 const common="import {writeFileSync,existsSync} from 'node:fs';process.on('SIGTERM',()=>{writeFileSync(process.argv[1].endsWith('kernel.mjs')?'kernel-stopped':'server-stopped','yes');process.exit(0)});setInterval(()=>{},1000);\n";
 const kernel=mode==='failure'?"process.stderr.write('fixture-secret-token');process.exit(9);":mode==='cancel'?"writeFileSync('kernel-started',String(process.pid));":"writeFileSync('kernel-started',String(process.pid));setTimeout(()=>{writeFileSync('kernel-listened','yes');process.send({event:'listen',pid:process.pid})},100);";
 const race=mode==='race'?"setInterval(()=>{if(existsSync('server-started'))process.exit(0)},5);":"";
 writeFileSync(resolve(f.release,'kernel.mjs'),common+kernel+race);
 writeFileSync(resolve(f.release,'server.mjs'),common+(mode==='serial'?"if(!existsSync('kernel-listened'))process.exit(8);":"")+"writeFileSync('server-started',String(process.pid));setTimeout(()=>process.send({event:'listen'}),"+(mode==='race'?'300':'30')+");");
 const identity=new IdentityStore(resolve(f.instance,'identity.sqlite'));identity.enroll({subjects:[],businesses:[],grants:[]});identity.close();new MonitoringStore(resolve(f.instance,'monitoring.sqlite')).close();new HostReceiver(resolve(f.instance,'receiver.sqlite')).close();
 for(const n of ['activity','manager']){const db=new DatabaseSync(resolve(f.instance,n+'.sqlite'));db.exec('CREATE TABLE mutex(n INTEGER); INSERT INTO mutex VALUES(1)');db.close()}
 const executableParent=resolve('.local/check-tests');mkdirSync(executableParent,{recursive:true,mode:0o700});
 const executableDir=realpathSync(mkdtempSync(resolve(executableParent,'startup-')));t.after(()=>rmSync(executableDir,{recursive:true,force:true}));
 const workerd=resolve(executableDir,'version-only.sh');writeFileSync(workerd,"#!/bin/sh\n[ \"$1\" = --version ] || exit 99\nprintf '%s\\n' 'workerd test-version'\n",{mode:0o700});
 f.configuration.workerd=workerd;writeFileSync(resolve(f.instance,'config.json'),JSON.stringify(f.configuration));
 const compatibility={identity:5,monitoring:1,receiver:2,storageContract:'a'.repeat(64)};
 const manifest={format:1,profile:PROFILE,targetVersion:'0.1.0-alpha.1',buildId:'startup-process-fixture',compatibility,features:{...FEATURES},runtime:{node:process.versions.node,workerd:'test-version'},files:Object.fromEntries(files(f.release).map(p=>[p.slice(f.release.length+1),hash(p)]))};
 writeFileSync(resolve(f.release,'release.json'),JSON.stringify(manifest));writeFileSync(resolve(f.instance,'state.json'),JSON.stringify({profile:PROFILE,compatibility}));writeFileSync(resolve(f.instance,'current.json'),JSON.stringify({current:f.release,previous:null}));return f;
}
function released(f){
 for(const name of ['kernel','server']){
  const marker=resolve(f.instance,name+'-started');if(existsSync(marker)){const pid=Number(readFileSync(marker));assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});}
 }
 for(const name of ['manager','activity']){const unlock=lock(f.instance,name,true);unlock()}
}
test('serve starts the HTTPS process only after identity readiness and releases handlers and locks',async t=>{
 const f=serviceFixture(t),before=['SIGTERM','SIGINT','disconnect'].map(s=>process.listenerCount(s));let event;
 await serve(f.instance,value=>{event=value;process.emit('SIGTERM')});
 assert.equal(event.identityAvailable,true);assert.equal(event.identityFailure,null);assert.ok(Number.isInteger(event.kernelPid));released(f);
 assert.deepEqual(['SIGTERM','SIGINT','disconnect'].map(s=>process.listenerCount(s)),before);
});
test('an identity process failure retains the monitoring process with a safe degraded reason',async t=>{
 const f=serviceFixture(t,'failure');let event;
 await serve(f.instance,value=>{event=value;assert.doesNotThrow(()=>process.kill(Number(readFileSync(resolve(f.instance,'server-started'))),0));process.emit('SIGTERM')});
 assert.equal(event.identityAvailable,false);assert.equal(event.identityFailure,'process_exit');assert.equal(event.kernelPid,null);assert.ok(!JSON.stringify(event).includes('fixture-secret-token'));released(f);
});
test('identity exit while HTTPS starts cannot be reported as identityAvailable true',async t=>{
 const f=serviceFixture(t,'race');let event;
 await serve(f.instance,value=>{event=value;process.emit('SIGTERM')});
 assert.equal(event.identityAvailable,false);assert.equal(event.identityFailure,'process_exit');assert.equal(event.kernelPid,null);released(f);
});
test('shutdown during identity startup cleans the child without starting HTTPS',async t=>{
 const f=serviceFixture(t,'cancel');let announced=false;const pending=serve(f.instance,()=>{announced=true});pending.catch(()=>{});
 try{await waitFile(resolve(f.instance,'kernel-started'),pending);process.emit('SIGTERM');await pending}
 finally{process.emit('SIGTERM');await pending.catch(()=>{})}
 assert.equal(announced,false);assert.equal(existsSync(resolve(f.instance,'server-started')),false);released(f);
});
