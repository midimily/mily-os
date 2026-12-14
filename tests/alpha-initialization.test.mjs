import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,realpathSync,existsSync,lstatSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync,spawnSync} from 'node:child_process';
import {initialize as initializeInstance} from '../p0/alpha/lifecycle.mjs';
import {initialize} from '../p0/alpha/cli.mjs';
import {PROFILE,FEATURES,files,hash,lock} from '../p0/alpha/release.mjs';

const cli=fileURLToPath(new URL('../p0/alpha/cli.mjs',import.meta.url));
const pause=ms=>new Promise(yes=>setTimeout(yes,ms));
async function waitForFile(file,pending){
 let finished=false,failure;
 pending.then(()=>{finished=true;failure=Error('Initialization unexpectedly completed before the failure boundary')},error=>{finished=true;failure=error});
 const end=Date.now()+8000;
 while(!existsSync(file)){if(finished)throw failure;if(Date.now()>=end)throw Error('Test process did not reach the expected boundary');await pause(25)}
}
function workspace(t){const dir=realpathSync(mkdtempSync(resolve(tmpdir(),'mily-alpha-init-')));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir}
function executableWorkspace(t){
 // The isolated Debian /tmp is noexec; only this version shim needs an executable mount.
 // Remove our unique directory, never an existing .local tree belonging to the operator.
 const parent=resolve('.local/check-tests');mkdirSync(parent,{recursive:true,mode:0o700});
 const dir=realpathSync(mkdtempSync(resolve(parent,'alpha-init-')));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;
}

// Failure-only fixture: real child processes exercise cancellation and cleanup.
// The version shim and stalled provisioner do not stand in for real workerd acceptance.
async function fixture(t,mode='ready'){
 const dir=workspace(t),release=resolve(dir,'release'),instance=resolve(dir,'instance'),key=resolve(dir,'key.pem'),cert=resolve(dir,'cert.pem');
 mkdirSync(release);mkdirSync(resolve(release,'bundle'));
 for(const name of ['cli.mjs','collector.mjs','password.mjs','server.mjs','workshop.capnp','bootstrap.capnp','app.js','index.html','style.css','bundle/server.js'])writeFileSync(resolve(release,name),'failure-boundary fixture\n');
 const releaseModule=new URL('../p0/alpha/release.mjs',import.meta.url).href;
 writeFileSync(resolve(release,'kernel.mjs'),`import {writeFileSync} from 'node:fs';import {lock} from ${JSON.stringify(releaseModule)};
 const unlock=lock(process.cwd(),'activity',false);
 process.on('SIGTERM',()=>{unlock();writeFileSync('child-stopped','yes');process.exit(0)});
 writeFileSync('child-pid',String(process.pid));
 ${mode==='fetch'?"process.send({event:'listen'});":''}setInterval(()=>{},1000);
 `);
 const m={format:1,profile:PROFILE,targetVersion:'0.1.0-alpha.1',buildId:'init-failure-fixture',compatibility:{identity:5,monitoring:1,receiver:2,storageContract:'a'.repeat(64)},features:{...FEATURES},runtime:{node:process.versions.node,workerd:'test-version'},files:Object.fromEntries(files(release).map(p=>[p.slice(release.length+1),hash(p)]))};
 writeFileSync(resolve(release,'release.json'),JSON.stringify(m));
 const workerd=resolve(executableWorkspace(t),'version-only.sh');writeFileSync(workerd,"#!/bin/sh\n[ \"$1\" = --version ] || exit 99\nprintf '%s\\n' 'workerd test-version'\n",{mode:0o700});
 execFileSync('openssl',['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost'],{stdio:'ignore',timeout:10000});chmodSync(key,0o600);
 const configuration={node:realpathSync(process.execPath),workerd,listenHost:'127.0.0.1',origin:'https://localhost:8443',port:8443,kernelPort:8788};
 const enrollment={accounts:[{username:'operator',passwordHash:'a'.repeat(64)}],businesses:[],grants:[]};
 return{dir,release,instance,key,cert,args:[release,instance,configuration,enrollment,key,cert]};
}
function stopped(c){
 const pid=Number(readFileSync(resolve(c.instance,'child-pid'),'utf8'));
 assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});assert.equal(readFileSync(resolve(c.instance,'child-stopped'),'utf8'),'yes');
 assert.equal(existsSync(resolve(c.instance,'state.json')),false);assert.equal(existsSync(resolve(c.instance,'current.json')),false);
 const unlock=lock(c.instance,'activity',true);unlock();
 assert.equal(lstatSync(c.instance).mode&0o077,0);
 for(const name of ['config.json','identity.sqlite','monitoring.sqlite','receiver.sqlite','tls-key.pem'])assert.equal(lstatSync(resolve(c.instance,name)).mode&0o077,0);
}

test('importing the CLI exposes initialization without running a command',()=>{
 const imported=spawnSync(process.execPath,['--input-type=module','-e',`const cli=await import(${JSON.stringify(new URL('../p0/alpha/cli.mjs',import.meta.url).href)});console.log(typeof cli.initialize);`],{encoding:'utf8'});
 assert.equal(imported.status,0,imported.stderr);assert.equal(imported.stdout,'function\n');
 const direct=spawnSync(process.execPath,[cli],{encoding:'utf8'});assert.equal(direct.status,1);assert.match(direct.stderr,/Usage:/);
});
test('CLI initialization still refuses a public enrollment file before creating state',t=>{
 const dir=workspace(t),enrollment=resolve(dir,'enrollment.json'),instance=resolve(dir,'instance');writeFileSync(enrollment,'{}',{mode:0o644});chmodSync(enrollment,0o644);
 const result=spawnSync(process.execPath,[cli,'init',resolve(dir,'release'),instance,resolve(dir,'config.json'),enrollment,resolve(dir,'key.pem'),resolve(dir,'cert.pem')],{encoding:'utf8'});
 assert.equal(result.status,1);assert.match(result.stderr,/Enrollment file permissions too broad/);assert.equal(existsSync(instance),false);
});
test('cancelling initialization before readiness waits for the real child and its lock',async t=>{
 const c=await fixture(t),controller=new AbortController(),pending=initializeInstance(...c.args,{signal:controller.signal});pending.catch(()=>{});
 try{await waitForFile(resolve(c.instance,'child-pid'),pending);assert.throws(()=>lock(c.instance,'activity',true),/busy/);controller.abort(new Error('cancelled at readiness'));await assert.rejects(pending,/cancelled at readiness/);stopped(c)}
 finally{controller.abort();await pending.catch(()=>{})}
});
test('cancelling a pending enrollment request stops the provisioner without marking initialization complete',async t=>{
 const c=await fixture(t,'fetch'),controller=new AbortController(),originalFetch=globalThis.fetch;
 // A deliberately stalled transport tests AbortSignal propagation without network access.
 globalThis.fetch=async(url,{signal})=>{assert.equal(url,'http://127.0.0.1:8788/enroll');return new Promise((yes,no)=>{signal.throwIfAborted();signal.addEventListener('abort',()=>no(signal.reason),{once:true});writeFileSync(resolve(c.instance,'request-started'),'yes')})};
 const pending=initializeInstance(...c.args,{signal:controller.signal});pending.catch(()=>{});
 try{await waitForFile(resolve(c.instance,'request-started'),pending);controller.abort(new Error('cancelled during enrollment'));await assert.rejects(pending,/cancelled during enrollment/);stopped(c)}
 finally{controller.abort();await pending.catch(()=>{});globalThis.fetch=originalFetch}
});
test('the initialization deadline fails and removes temporary signal handlers',async t=>{
 const c=await fixture(t),term=process.listenerCount('SIGTERM'),interrupt=process.listenerCount('SIGINT');
 await assert.rejects(initialize(...c.args,{timeoutMs:250}),/initialization timed out/);
 assert.equal(process.listenerCount('SIGTERM'),term);assert.equal(process.listenerCount('SIGINT'),interrupt);
 assert.equal(existsSync(resolve(c.instance,'state.json')),false);
 if(existsSync(resolve(c.instance,'child-pid')))stopped(c);
 await assert.rejects(initialize(...c.args,{timeoutMs:60001}),/between 1 and 60000/);
});
test('an already cancelled initialization refuses before touching a destination',async t=>{
 const dir=workspace(t),instance=resolve(dir,'instance'),controller=new AbortController();controller.abort(new Error('cancelled before start'));
 await assert.rejects(initializeInstance(resolve(dir,'missing-release'),instance,{}, {},'', '',{signal:controller.signal}),/cancelled before start/);assert.equal(existsSync(instance),false);
});
