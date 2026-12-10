import {mkdirSync,writeFileSync,readFileSync,cpSync,renameSync,openSync,closeSync,fsyncSync,lstatSync} from 'node:fs';
import {resolve,relative,dirname} from 'node:path';
import {fork,execFileSync} from 'node:child_process';
import {X509Certificate,createPublicKey} from 'node:crypto';
import {isIP} from 'node:net';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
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
export function child(instance,release,file,args=[]){
 const c=settings(instance);
 const proc=fork(resolve(release,file),[release,...args],{cwd:instance,execPath:c.node,env:{PATH:process.env.PATH,LANG:'C.UTF-8'},stdio:['ignore','ignore','pipe','ipc']});
 let logBytes=0;proc.stderr.on('data',b=>{logBytes+=b.length;if(logBytes>65536)proc.kill('SIGTERM')});
 const ready=new Promise((yes,no)=>{const timer=setTimeout(()=>{proc.kill('SIGTERM');no(new Error('Service startup timeout'))},10000);proc.once('error',()=>{clearTimeout(timer);no(new Error('Service start failed'))});proc.once('exit',()=>{clearTimeout(timer);no(new Error('Service exited before ready'))});proc.on('message',m=>{if(m?.event==='listen'){clearTimeout(timer);yes(m)}})});
 // Always consume a rejected readiness promise even when shutdown wins a race.
 ready.catch(()=>{});
 return{proc,ready};
}
export async function stop(entry){if(!entry||entry.proc.exitCode!==null||entry.proc.signalCode!==null)return;await new Promise(done=>{const t=setTimeout(()=>entry.proc.kill('SIGKILL'),3000);entry.proc.once('exit',()=>{clearTimeout(t);done()});entry.proc.kill('SIGTERM')})}
export async function initialize(release,instance,configuration,enrollment,tlsKey,tlsCert){
 process.umask(0o077);const m=verifyRelease(directory(release)),c=config(configuration);
 demand(enrollment&&Object.keys(enrollment).sort().join()==='accounts,businesses,grants','Invalid enrollment');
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
 mutexes(instance);const unlock=lock(instance,'activity',true);
 try{
  const store=new IdentityStore(resolve(instance,'identity.sqlite'));
  try{store.enroll({subjects:enrollment.accounts.map(a=>a.username),businesses:enrollment.businesses,grants:enrollment.grants})}finally{store.close()}
  const observations=new MonitoringStore(resolve(instance,'monitoring.sqlite'));observations.close();const receiver=new HostReceiver(resolve(instance,'receiver.sqlite'));receiver.close();
  runtimeConfig(instance,release);
 }finally{unlock()}
 const provisioner=child(instance,release,'kernel.mjs',['bootstrap']);
 try{
  await provisioner.ready;
  for(const account of enrollment.accounts){const body=JSON.stringify(account),r=await fetch(`http://127.0.0.1:${c.kernelPort}/enroll`,{method:'POST',headers:{authorization:`Bearer ${readFileSync(resolve(instance,'alpha-key.txt'),'utf8')}`,'content-type':'application/json','content-length':String(Buffer.byteLength(body))},body,redirect:'error',signal:AbortSignal.timeout(5000)});await r.body?.cancel();demand(r.status===200,'Internal account initialization failed; partial directory retained')}
 }finally{await stop(provisioner)}
 write(resolve(instance,'state.json'),{profile:PROFILE,compatibility:m.compatibility});write(resolve(instance,'current.json'),{current:release,previous:null});
 return{initialized:true,buildId:m.buildId};
}
function snapshotLocked(instance,destination){
 freshDestination(instance,destination);mkdirSync(destination,{mode:0o700});const inventory={};
 const roots=['state','state.json','config.json','current.json','identity.sqlite','monitoring.sqlite','receiver.sqlite','alpha-key.txt','revocation-key.txt','tls-key.pem','tls-cert.pem'];
 for(const name of roots){const source=resolve(instance,name);if(lstatSync(source).isDirectory()){files(source);cpSync(source,resolve(destination,name),{recursive:true,errorOnExist:true,force:false})}else{regular(source);cpSync(source,resolve(destination,name),{errorOnExist:true,force:false})}}
 // Databases are closed; refusal is safer than a partial main-file snapshot with outstanding WAL.
 for(const name of ['identity.sqlite','monitoring.sqlite','receiver.sqlite'])for(const suffix of ['-wal','-journal']){try{demand(lstatSync(resolve(instance,name+suffix)).size===0,'Outstanding database journal')}catch(e){if(e.code!=='ENOENT')throw e}}
 for(const p of files(destination))inventory[relative(destination,p)]=hash(p);
 write(resolve(destination,'snapshot.json'),{format:1,profile:PROFILE,createdAt:new Date().toISOString(),files:inventory});return{snapshot:destination,fileCount:Object.keys(inventory).length};
}
export function snapshot(instance,destination){directory(instance);const unlock=lock(instance,'activity',true);try{const pointer=read(resolve(instance,'current.json'));checkState(instance,verifyRelease(pointer.current));return snapshotLocked(instance,destination)}finally{unlock()}}
function atomicPointer(instance,value){const path=resolve(instance,'current.next');write(path,value);const fd=openSync(path,'r');fsyncSync(fd);closeSync(fd);renameSync(path,resolve(instance,'current.json'));const dir=openSync(instance,'r');fsyncSync(dir);closeSync(dir)}
export function switchRelease(instance,release,backup){
 directory(instance);const m=verifyRelease(release),unlock=lock(instance,'activity',true);
 try{checkState(instance,m);const old=read(resolve(instance,'current.json'));verifyRelease(old.current);const saved=snapshotLocked(instance,backup);atomicPointer(instance,{current:release,previous:old.current});return{...saved,buildId:m.buildId}}
 finally{unlock()}
}
export function restore(source,destination,release){
 directory(source);const m=verifyRelease(release),snap=read(regular(resolve(source,'snapshot.json')));
 demand(snap.format===1&&snap.profile===PROFILE,'Invalid snapshot');
 const actual=files(source).map(p=>relative(source,p)).filter(p=>p!=='snapshot.json').sort();demand(JSON.stringify(actual)===JSON.stringify(Object.keys(snap.files).sort()),'Snapshot inventory mismatch');
 for(const p of actual)demand(hash(resolve(source,p))===snap.files[p],'Snapshot checksum mismatch');
 checkState(source,m);freshDestination(source,destination);mkdirSync(destination,{mode:0o700});
 for(const p of actual){const target=resolve(destination,p);mkdirSync(resolve(target,'..'),{recursive:true,mode:0o700});cpSync(resolve(source,p),target,{errorOnExist:true,force:false})}
 writeFileSync(resolve(destination,'current.json'),JSON.stringify({current:release,previous:null})+'\n',{mode:0o600});mutexes(destination);return{restored:true};
}
export async function serve(instance,onReady=()=>{}){
 process.umask(0o077);directory(instance);demand(process.getuid?.()!==0&&(lstatSync(instance).mode&0o077)===0,'Serve as the private instance owner, never root');const unlockManager=lock(instance,'manager',true);let unlockActivity,kernel,server;
 try{
  const exclusive=lock(instance,'activity',true);
  let release,c;try{release=read(resolve(instance,'current.json')).current;const m=verifyRelease(release);checkState(instance,m);c=settings(instance);runtimes(c,m);runtimeConfig(instance,release)}finally{exclusive()}
  unlockActivity=lock(instance,'activity',false);
  kernel=child(instance,release,'kernel.mjs');server=child(instance,release,'server.mjs');
  const [kernelReady]=await Promise.all([kernel.ready.catch(()=>null),server.ready]);
  onReady({event:'ready',origin:c.origin,buildId:read(resolve(release,'release.json')).buildId,identityAvailable:!!kernelReady,kernelPid:kernelReady?.pid??null});
  await new Promise(resolve=>{
   let stopping=false;const finish=()=>{stopping=true;resolve()};
   for(const s of ['SIGTERM','SIGINT','disconnect'])process.once(s,finish);
   // Expected child exits during shutdown are not service failures.
   // A kernel failure leaves the monitor alive for existing sessions.
   kernel.proc.once('exit',()=>{if(!stopping)process.stdout.write(JSON.stringify({event:'identity_unavailable'})+'\n')});
   server.proc.once('exit',()=>{if(!stopping)process.exitCode=1;finish()});
  });
 }finally{await stop(server);await stop(kernel);unlockActivity?.();unlockManager()}
}
