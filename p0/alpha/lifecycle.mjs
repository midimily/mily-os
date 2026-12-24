import {mkdirSync,writeFileSync,readFileSync,cpSync,renameSync,openSync,closeSync,fsyncSync,lstatSync} from 'node:fs';
import {resolve,relative,dirname} from 'node:path';
import {fork,execFileSync} from 'node:child_process';
import {X509Certificate,createPublicKey} from 'node:crypto';
import {isIP} from 'node:net';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createControl,invalidate,seal,claim,checkCheckpoint} from './recovery.mjs';
import {verifyHostStores} from '../collector/host-pool.mjs';
import {HostReceiver} from '../collector/receiver.mjs';
import {IdentityStore} from '../identity/store.mjs';
import {MonitoringStore} from '../identity/monitoring-store.mjs';
import {PROFILE,verifyRelease,checkState,config,read,directory,files,hash,lock,demand,regular} from './release.mjs';
function runtimes(c,m){
 demand(execFileSync(c.node,['--version'],{encoding:'utf8',timeout:5000}).trim()==='v'+m.runtime.node,'Node version mismatch');
 demand(execFileSync(c.workerd,['--version'],{encoding:'utf8',timeout:5000}).trim()==='workerd '+m.runtime.workerd,'workerd version mismatch');
}
function freshDestination(source,destination){demand(resolve(destination)===destination&&!destination.startsWith(source+'/')&&destination!==source,'Destination must be a separate fresh directory');directory(dirname(destination))}
export function write(path,value){writeFileSync(path,typeof value==='string'?value:JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600})}
function mutexes(instance){for(const name of ['activity','manager']){const db=new DatabaseSync(resolve(instance,name+'.sqlite'));db.exec('CREATE TABLE mutex(n INTEGER); INSERT INTO mutex VALUES(1)');db.close()}}
function settings(instance){return config(read(regular(resolve(instance,'config.json'))))}
function runtimeConfig(instance,release){
 const prefix=p=>JSON.stringify(p+'/').slice(0,-1);
 for(const name of ['workshop.capnp','bootstrap.capnp']){
  const data=readFileSync(resolve(release,name),'utf8').replaceAll('"$RELEASE/',prefix(relative(instance,release))).replaceAll('"$INSTANCE/',prefix('.'));
  writeFileSync(resolve(instance,name),data,{mode:0o600});
 }
}
function startupError(code){const error=new Error({startup_timeout:'Service startup timeout',spawn_error:'Service start failed',process_exit:'Service exited before ready'}[code]);error.code=code;return error}
const alive=entry=>!!entry?.proc.pid&&entry.proc.exitCode===null&&entry.proc.signalCode===null&&entry.proc.connected;
export function child(instance,release,file,args=[],{timeoutMs=10000}={}){
 demand(Number.isSafeInteger(timeoutMs)&&timeoutMs>=1&&timeoutMs<=10000,'Child startup timeout must be between 1 and 10000 ms');
 const c=settings(instance);
 const proc=fork(resolve(release,file),[release,...args],{cwd:instance,execPath:c.node,env:{PATH:process.env.PATH,LANG:'C.UTF-8'},stdio:['ignore','ignore','pipe','ipc']});
 let logBytes=0;proc.stderr.on('data',b=>{logBytes+=b.length;if(logBytes>65536)proc.kill('SIGTERM')});
 let failureReason=null;
 const ready=new Promise((yes,no)=>{
  const fail=code=>{failureReason??=code;clearTimeout(timer);no(startupError(failureReason))};
  const timer=setTimeout(()=>{fail('startup_timeout');proc.kill('SIGTERM')},timeoutMs);
  proc.once('error',()=>fail('spawn_error'));
  proc.once('exit',()=>fail('process_exit'));proc.once('disconnect',()=>fail('process_exit'));
  proc.on('message',m=>{if(m?.event==='listen'&&!failureReason&&proc.exitCode===null&&proc.signalCode===null&&proc.connected){clearTimeout(timer);yes(m)}});
 });
 // Always consume a rejected readiness promise even when shutdown wins a race.
 ready.catch(()=>{});
 return{proc,ready,get failureReason(){return failureReason}};
}
export async function stop(entry){if(!entry||!entry.proc.pid||entry.proc.exitCode!==null||entry.proc.signalCode!==null)return;await new Promise(done=>{const t=setTimeout(()=>entry.proc.kill('SIGKILL'),3000);entry.proc.once('exit',()=>{clearTimeout(t);done()});entry.proc.kill('SIGTERM')})}
export async function initialize(release,instance,configuration,enrollment,tlsKey,tlsCert,{signal}={}){
 signal?.throwIfAborted();
 process.umask(0o077);const m=verifyRelease(directory(release)),c=config(configuration);
 demand(enrollment&&Object.keys(enrollment).sort().join()==='accounts,businesses,grants','Invalid enrollment');
 if(m.betaTest)demand(c.listenHost==='127.0.0.1'&&new URL(c.origin).hostname==='localhost'&&
   Array.isArray(enrollment.businesses)&&!enrollment.businesses.length&&Array.isArray(enrollment.grants)&&!enrollment.grants.length,
   'Beta test requires an empty localhost instance');
 demand(enrollment.accounts?.length>=1&&enrollment.accounts.length<=10,'Internal accounts required');
 demand(new Set(enrollment.accounts.map(a=>a.username)).size===enrollment.accounts.length,'Duplicate accounts');
 for(const a of enrollment.accounts)demand(Object.keys(a).sort().join()==='passwordHash,username'&&/^[a-z][a-z0-9_]{0,127}$/.test(a.username)&&/^[a-f0-9]{64}$/.test(a.passwordHash),'Invalid internal account');
 runtimes(c,m);freshDestination(release,instance);
 regular(tlsKey);regular(tlsCert);
 const cert=new X509Certificate(readFileSync(tlsCert)),hostname=new URL(c.origin).hostname;
 demand((isIP(hostname)?cert.checkIP(hostname):cert.checkHost(hostname))&&Date.parse(cert.validFrom)<=Date.now()&&Date.parse(cert.validTo)>Date.now(),'TLS certificate host or validity mismatch');
 demand(cert.publicKey.export({type:'spki',format:'pem'})===createPublicKey(readFileSync(tlsKey)).export({type:'spki',format:'pem'}),'TLS key mismatch');
 demand((lstatSync(tlsKey).mode&0o077)===0,'TLS private key permissions too broad');
 mkdirSync(instance,{mode:0o700});directory(instance);mkdirSync(resolve(instance,'state'),{mode:0o700});
 write(resolve(instance,'config.json'),c);write(resolve(instance,'alpha-key.txt'),randomBytes(32).toString('hex'));write(resolve(instance,'revocation-key.txt'),randomBytes(32).toString('hex'));
 write(resolve(instance,'tls-key.pem'),readFileSync(tlsKey,'utf8'));write(resolve(instance,'tls-cert.pem'),readFileSync(tlsCert,'utf8'));
 if(m.betaTest?.multi)createControl(instance);
 mutexes(instance);const unlock=lock(instance,'activity',true);
 try{
  const store=new IdentityStore(resolve(instance,'identity.sqlite'));
  try{store.enroll({subjects:enrollment.accounts.map(a=>a.username),businesses:enrollment.businesses,grants:enrollment.grants})}finally{store.close()}
  const observations=new MonitoringStore(resolve(instance,'monitoring.sqlite'));observations.close();const receiver=new HostReceiver(resolve(instance,'receiver.sqlite'));receiver.close();
  runtimeConfig(instance,release);
 }finally{unlock()}
 signal?.throwIfAborted();
 const provisioner=child(instance,release,'kernel.mjs',['bootstrap']);
 let abortReady;
 const cancelled=signal?new Promise((yes,no)=>{abortReady=()=>no(signal.reason);signal.addEventListener('abort',abortReady,{once:true})}):null;
 try{
  await (cancelled?Promise.race([provisioner.ready,cancelled]):provisioner.ready);
  for(const account of enrollment.accounts){signal?.throwIfAborted();const body=JSON.stringify(account),requestTimeout=AbortSignal.timeout(5000),r=await fetch(`http://127.0.0.1:${c.kernelPort}/enroll`,{method:'POST',headers:{authorization:`Bearer ${readFileSync(resolve(instance,'alpha-key.txt'),'utf8')}`,'content-type':'application/json','content-length':String(Buffer.byteLength(body))},body,redirect:'error',signal:signal?AbortSignal.any([signal,requestTimeout]):requestTimeout});await r.body?.cancel();demand(r.status===200,'Internal account initialization failed; partial directory retained')}
 }finally{if(abortReady)signal.removeEventListener('abort',abortReady);await stop(provisioner)}
 signal?.throwIfAborted();
 write(resolve(instance,'state.json'),{profile:PROFILE,compatibility:m.compatibility});write(resolve(instance,'current.json'),{current:release,previous:null});
 return{initialized:true,buildId:m.buildId};
}
function snapshotLocked(instance,destination,manifest){
 const beta=manifest.betaTest?.multi===1;
 if(beta)verifyHostStores(instance);
 else demand(!lstatSync(resolve(instance,'test-products'),{throwIfNoEntry:false}),'Alpha snapshots do not cover Beta test installations');
 freshDestination(instance,destination);mkdirSync(destination,{mode:0o700});const inventory={};
 const roots=['state','state.json','config.json','current.json','identity.sqlite','monitoring.sqlite','receiver.sqlite','alpha-key.txt','revocation-key.txt','tls-key.pem','tls-cert.pem'];
 if(beta){
  roots.push('recovery.json');
  for(const extra of ['hosts','trends.sqlite','test-products','staging-products'])
    if(lstatSync(resolve(instance,extra),{throwIfNoEntry:false}))roots.push(extra);
 }
 for(const name of roots){const source=resolve(instance,name);if(lstatSync(source).isDirectory()){files(source);cpSync(source,resolve(destination,name),{recursive:true,errorOnExist:true,force:false})}else{regular(source);cpSync(source,resolve(destination,name),{errorOnExist:true,force:false})}}
 // Databases are closed; refusal is safer than a partial main-file snapshot with outstanding WAL.
 for(const name of ['identity.sqlite','monitoring.sqlite','receiver.sqlite',...(beta?['trends.sqlite']:[])])for(const suffix of ['-wal','-journal']){try{demand(lstatSync(resolve(instance,name+suffix)).size===0,'Outstanding database journal')}catch(e){if(e.code!=='ENOENT')throw e}}
 for(const p of files(destination)){
   if(beta&&/\.sqlite-(wal|journal)$/.test(p))demand(!lstatSync(p).size,'Outstanding database journal');
   inventory[relative(destination,p)]=hash(p);
 }
 write(resolve(destination,'snapshot.json'),{format:1,profile:PROFILE,createdAt:new Date().toISOString(),files:inventory});
 if(beta)seal(instance,destination);
 return{snapshot:destination,fileCount:Object.keys(inventory).length};
}
export function snapshot(instance,destination){directory(instance);const unlock=lock(instance,'activity',true);try{const pointer=read(resolve(instance,'current.json'));const manifest=verifyRelease(pointer.current);checkState(instance,manifest);return snapshotLocked(instance,destination,manifest)}finally{unlock()}}
function atomicPointer(instance,value){const path=resolve(instance,'current.next');write(path,value);const fd=openSync(path,'r');fsyncSync(fd);closeSync(fd);renameSync(path,resolve(instance,'current.json'));const dir=openSync(instance,'r');fsyncSync(dir);closeSync(dir)}
export function switchRelease(instance,release,backup){
 directory(instance);const m=verifyRelease(release),unlock=lock(instance,'activity',true);
 try{checkState(instance,m);const old=read(resolve(instance,'current.json'));verifyRelease(old.current);const saved=snapshotLocked(instance,backup,m);atomicPointer(instance,{current:release,previous:old.current});return{...saved,buildId:m.buildId}}
 finally{unlock()}
}
export function restore(source,destination,release){
 directory(source);const m=verifyRelease(release),snapshotFile=regular(resolve(source,'snapshot.json'));
 const checksum=hash(snapshotFile),snap=read(snapshotFile);
 demand(hash(snapshotFile)===checksum,'Snapshot changed');
 demand(snap.format===1&&snap.profile===PROFILE,'Invalid snapshot');
 const actual=files(source).map(p=>relative(source,p)).filter(p=>p!=='snapshot.json').sort();demand(JSON.stringify(actual)===JSON.stringify(Object.keys(snap.files).sort()),'Snapshot inventory mismatch');
 for(const p of actual)demand(hash(resolve(source,p))===snap.files[p],'Snapshot checksum mismatch');
 // SQLite can create WAL sidecars even when opened read-only. Keep the
 // sealed Beta inventory immutable, and verify schemas on the private copy.
 if(m.betaTest?.multi)checkCheckpoint(source,checksum);
 else checkState(source,m);
 freshDestination(source,destination);mkdirSync(destination,{mode:0o700});
 for(const p of actual){const target=resolve(destination,p);mkdirSync(resolve(target,'..'),{recursive:true,mode:0o700});cpSync(resolve(source,p),target,{errorOnExist:true,force:false})}
 if(m.betaTest?.multi){
   for(const p of actual)demand(hash(resolve(destination,p))===snap.files[p],'Copy checksum mismatch');
   checkState(destination,m);
   verifyHostStores(destination);
 }
 mutexes(destination);
 writeFileSync(resolve(destination,'current.json'),JSON.stringify({current:release,previous:null})+'\n',{mode:0o600,flush:true});
 if(m.betaTest?.multi)claim(destination,checksum);
 return{restored:true};
}
export async function serve(instance,onReady=()=>{}){
 process.umask(0o077);directory(instance);demand(process.getuid?.()!==0&&(lstatSync(instance).mode&0o077)===0,'Serve as the private instance owner, never root');const unlockManager=lock(instance,'manager',true);let unlockActivity,kernel,server;
 let stopping=false,announced=false,finish;
 const shutdown=new Promise(done=>{finish=()=>{stopping=true;done()}});
 const signals=['SIGTERM','SIGINT','disconnect'];for(const name of signals)process.once(name,finish);
 try{
  const exclusive=lock(instance,'activity',true);
  let release,c;try{release=read(resolve(instance,'current.json')).current;const m=verifyRelease(release);checkState(instance,m);c=settings(instance);runtimes(c,m);invalidate(instance,m);runtimeConfig(instance,release)}finally{exclusive()}
  unlockActivity=lock(instance,'activity',false);
  // Start the identity kernel before the HTTPS worker so their cold starts do
  // not compete under a small CPU/memory budget. Each deadline stays bounded.
  kernel=child(instance,release,'kernel.mjs');
  kernel.proc.once('exit',()=>{if(announced&&!stopping)process.stdout.write(JSON.stringify({event:'identity_unavailable',identityFailure:kernel.failureReason??'process_exit'})+'\n')});
  let identityFailure=null;
  const kernelReady=await Promise.race([kernel.ready.catch(error=>{identityFailure=error.code;return null}),shutdown.then(()=>null)]);
  if(stopping)return;
  // A failed kernel must release its resources before the degraded monitor
  // starts. Existing monitoring sessions remain readable without new logins.
  if(!kernelReady)await stop(kernel);
  if(stopping)return;
  server=child(instance,release,'server.mjs');
  server.proc.once('exit',()=>{if(announced&&!stopping){process.exitCode=1;finish()}});
  await Promise.race([server.ready,shutdown]);
  if(stopping)return;
  if(!alive(server)||server.failureReason)throw startupError(server.failureReason??'process_exit');
  const identityAvailable=!!kernelReady&&alive(kernel)&&!kernel.failureReason;
  if(!identityAvailable)identityFailure??=kernel.failureReason??'process_exit';
  announced=true;
  onReady({event:'ready',origin:c.origin,buildId:read(resolve(release,'release.json')).buildId,identityAvailable,identityFailure:identityAvailable?null:identityFailure,kernelPid:identityAvailable?kernelReady.pid??null:null});
  await shutdown;
 }finally{for(const name of signals)process.removeListener(name,finish);await stop(server);await stop(kernel);unlockActivity?.();unlockManager()}
}
