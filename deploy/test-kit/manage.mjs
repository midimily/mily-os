import {mkdirSync,readFileSync,writeFileSync,cpSync,existsSync,chmodSync,openSync,closeSync,fsyncSync,renameSync,lstatSync} from 'node:fs';
import {resolve,dirname,relative} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:net';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {demand,json,directory,path,privateFile,regular,inventory,sha,verifyKit,preflight,sameCompatibility,unitText,isTrialKit} from './policy.mjs';
import {assertTrialSite} from './trial-resources.mjs';
const home=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const out=v=>console.log(JSON.stringify(v));
function write(p,data){writeFileSync(p,typeof data==='string'?data:JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600})}
function atomic(p,value){const temp=p+'.'+randomUUID()+'.next';write(temp,value);const fd=openSync(temp,'r');fsyncSync(fd);closeSync(fd);renameSync(temp,p);const dir=openSync(dirname(p),'r');fsyncSync(dir);closeSync(dir)}
function fresh(p){path(p);directory(dirname(p));demand(!existsSync(p),'Destination already exists; never overwrite');mkdirSync(p,{mode:0o700})}
function lock(file,initialize=false){if(!initialize)regular(file);const db=new DatabaseSync(file);try{if(initialize)db.exec('CREATE TABLE IF NOT EXISTS mutex(n INTEGER)');db.exec('BEGIN EXCLUSIVE');db.prepare('SELECT count(*) FROM sqlite_schema').get();return()=>{db.exec('ROLLBACK');db.close()}}catch(e){db.close();throw new Error('Service or installation is busy',{cause:e})}}
function collectorLock(prefix){const p=resolve(prefix,'data/lease.sqlite');return existsSync(p)?lock(p):()=>{}}
function copyKit(source,destination){cpSync(source,destination,{recursive:true,errorOnExist:true,force:false});for(const p of inventory(destination))chmodSync(p,p.includes('/bin/')||p.endsWith('.sh')?0o500:0o400)}
function backupCollector(prefix,dest,m){
 demand(!dest.startsWith(prefix+'/')||dest.startsWith(prefix+'/backups/'),'Backup must not be inside config or data');
 fresh(dest);for(const name of ['config','data']){for(const p of inventory(resolve(prefix,name)))demand(!p.endsWith('-wal')&&!p.endsWith('-journal'),'Outstanding collector database journal');cpSync(resolve(prefix,name),resolve(dest,name),{recursive:true,errorOnExist:true,force:false})}
 const files=Object.fromEntries(inventory(dest).map(p=>[relative(dest,p),sha(p)]));write(resolve(dest,'collector-backup.json'),{format:1,role:'collector',compatibility:m.compatibility,files});
}
function current(prefix){
 directory(prefix);demand((lstatSync(prefix).mode&0o077)===0&&lstatSync(prefix).uid===process.getuid()&&process.getuid()!==0,'Private prefix owned by current non-root user required');
 const installed=json(resolve(prefix,'installation.json'));let id=json(resolve(prefix,'active.json')).releaseId;
 if(installed.role==='platform'&&existsSync(resolve(prefix,'instance/current.json'))){const active=json(resolve(prefix,'instance/current.json')).current;demand(dirname(dirname(active))===resolve(prefix,'versions')&&active.endsWith('/app'),'Unexpected platform release pointer');id=dirname(active).split('/').at(-1)}
 demand(/^[a-z0-9-]{1,100}$/.test(id),'Invalid active release');const kit=resolve(prefix,'versions',id),manifest=verifyKit(kit,resolve(prefix,'trusted-signing-public.pem'));demand(manifest.role===installed.role&&manifest.releaseId===id,'Installation role mismatch');return{kit,manifest};
}
function runCommand(kit,args){return execFileSync(resolve(kit,'bin/node'),[resolve(kit,'app/cli.mjs'),...args],{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:60000,maxBuffer:65536})}
async function freePorts(config){for(const [host,port] of [[config.listenHost,config.port],['127.0.0.1',config.kernelPort]])await new Promise((yes,no)=>{const s=createServer();s.once('error',()=>no(new Error('Configured port unavailable')));s.listen({host,port,exclusive:true},()=>s.close(yes))})}
function assertPlatform(m){demand(m.role==='platform','Platform operation required')}
function assertCollector(m){demand(m.role==='collector','Collector operation required')}
async function password(prompt){
 demand(process.stdin.isTTY&&process.stdout.isTTY,'Interactive terminal required; password is never accepted in argv or environment');process.stdout.write(prompt);process.stdin.setRawMode(true);process.stdin.resume();let value='';
 return new Promise((yes,no)=>{function done(e){process.stdin.off('data',on);process.stdin.setRawMode(false);process.stdin.pause();process.stdout.write('\n');e?no(e):yes(value)}function on(b){for(const c of b.toString()){if(c==='\u0003'){done(new Error('Cancelled'));return}if(c==='\r'||c==='\n'){done();return}if(c==='\u007f'){value=value.slice(0,-1);continue}if(c>=' '&&value.length<128)value+=c}}process.stdin.on('data',on)});
}
async function main(){
 process.umask(0o077);const [op,...args]=process.argv.slice(2);
 if(op==='install'){
  demand(args.length===2,'install prefix trusted-public-key');const prefix=path(args[0]),key=path(args[1]),m=verifyKit(home,key);const check=preflight(m,dirname(prefix));demand(!existsSync(prefix),'Installation prefix already exists');
  fresh(prefix);mkdirSync(resolve(prefix,'versions'));mkdirSync(resolve(prefix,'config'));mkdirSync(resolve(prefix,'backups'));if(m.role==='collector')mkdirSync(resolve(prefix,'data'));
  const kit=resolve(prefix,'versions',m.releaseId);copyKit(home,kit);cpSync(key,resolve(prefix,'trusted-signing-public.pem'),{errorOnExist:true,force:false});chmodSync(resolve(prefix,'trusted-signing-public.pem'),0o400);
  write(resolve(prefix,'installation.json'),{format:1,role:m.role,owner:process.getuid()});write(resolve(prefix,'active.json'),{releaseId:m.releaseId});const release=lock(resolve(prefix,'control.sqlite'),true);release();
  write(resolve(prefix,'milyctl'),`#!/bin/sh\nexec '${kit}/bin/node' '${kit}/tools/manage.mjs' --prefix '${prefix}' "$@"\n`);chmodSync(resolve(prefix,'milyctl'),0o500);out({installed:true,role:m.role,releaseId:m.releaseId,preflight:check});return;
 }
 demand(op==='--prefix'&&args.length>=2,'Use install.sh or installed milyctl');const [prefixArg,action,...rest]=args,prefix=path(prefixArg),{kit,manifest:m}=current(prefix);
 const instance=resolve(prefix,'instance'),configFile=resolve(prefix,'config/collector.json');
 if(action==='preflight'){demand(rest.length===0,'preflight takes no arguments');out(preflight(m,prefix));return}
 if(action==='diagnose'){
  demand(rest.length===0,'diagnose takes no arguments');const result={role:m.role,version:m.version,releaseId:m.releaseId,initialized:existsSync(m.role==='platform'?resolve(instance,'state.json'):configFile),retired:existsSync(resolve(prefix,'retired.json')),liveHealth:'not_checked'};
  if(m.role==='collector'){result.queues=[];for(const name of ['queue.sqlite','application-queue.sqlite']){const p=resolve(prefix,'data',name);if(existsSync(p)){const db=new DatabaseSync(p,{readOnly:true});try{result.queues.push({name,...db.prepare('SELECT dropped,failures,paused FROM state WHERE id=1').get(),queued:db.prepare('SELECT count(*) n FROM queue').get().n})}finally{db.close()}}}}
  out(result);return;
 }
 if(action==='run'||action==='once'){
  demand(rest.length===0&&!existsSync(resolve(prefix,'retired.json')),'Retired or invalid run');demand(action!=='once'||m.role==='collector','once is collector only');preflight(m,prefix);
  let script,params;if(m.role==='platform'){regular(resolve(instance,'state.json'));if(isTrialKit(m))assertTrialSite(json(regular(resolve(instance,'config.json'))));script=resolve(kit,'app/cli.mjs');params=['serve',instance]}else{privateFile(configFile);script=resolve(kit,'app/collector.mjs');params=[action==='once'?'once':'run',configFile]}
  // The platform CLI already supervises its children; neither role needs a second Node manager.
  demand(typeof process.execve==='function','Pinned runtime process replacement is unavailable');
  process.execve(resolve(kit,'bin/node'),[resolve(kit,'bin/node'),script,...params],{PATH:'/usr/bin:/bin',LANG:'C.UTF-8'});
  throw new Error('Process replacement unexpectedly returned');
 }
 if(action==='enrollment'){
  if(isTrialKit(m))preflight(m,prefix);
  assertPlatform(m);demand(rest.length===4,'enrollment username business environment new-file');const [username,business,environment,dest]=rest;demand(/^[a-z][a-z0-9_]{0,127}$/.test(username)&&[business,environment].every(s=>/^[a-z][a-z0-9-]{0,63}$/.test(s)),'Invalid account or scope');path(dest);demand(!existsSync(dest),'Enrollment destination exists');let pw=await password('New internal password (12+ characters): '),again=await password('Repeat password: ');demand(pw.length>=12&&pw===again,'Password length or confirmation mismatch');const {hashPassword}=await import(pathToFileURL(resolve(kit,'app/password.mjs')));const digest=Buffer.from(await hashPassword(username,pw)).toString('hex');pw=again='';write(dest,{accounts:[{username,passwordHash:digest}],businesses:[{id:business,environment,name:business}],grants:[{subject:username,businessId:business,environment}]});out({enrollmentWritten:true});return;
 }
 if(action==='unit'){
  demand(rest.length===1,'unit new-file');path(rest[0]);demand(existsSync(m.role==='platform'?resolve(instance,'state.json'):configFile),'Initialize before generating a unit');write(rest[0],unitText(prefix,m.role,process.getuid(),process.getgid(),isTrialKit(m)?{resourceProfile:m.resourceProfile}:m.role==='platform'&&m.version==='0.1.0-alpha.1-test.e022'?{resourceProfile:'e022-small-vps'}:{}));out({unitWritten:true,installedIntoSystemd:false});return;
 }
 // Local operator mutations are serialized. Running services hold their own activity/queue leases.
 const unlock=lock(resolve(prefix,'control.sqlite'));try{
  if(action==='init-platform'){
   assertPlatform(m);demand(rest.length===4,'init-platform site.json enrollment.json tls-key.pem tls-cert.pem');preflight(m,prefix);
   const [site,enroll,key,cert]=rest.map(path),s=json(regular(site));demand(Object.keys(s).sort().join()==='kernelPort,listenHost,origin,port','Invalid site config');const c={...s,node:resolve(kit,'bin/node'),workerd:resolve(kit,'bin/workerd')};demand(['127.0.0.1','0.0.0.0'].includes(c.listenHost)&&[c.port,c.kernelPort].every(n=>Number.isInteger(n)&&n>=1024&&n<=65535)&&c.port!==c.kernelPort,'Invalid ports');if(isTrialKit(m))assertTrialSite(c);privateFile(enroll);privateFile(key);await freePorts(c);const runtimeConfig=resolve(prefix,'config/platform-runtime.json');write(runtimeConfig,c);
   if(m.version==='0.1.0-alpha.1-test.e022'||isTrialKit(m)){
    // current() has verified this complete kit. Keep control.sqlite locked until
    // initialization and child cleanup finish, without retaining another Node CLI.
    const {initialize}=await import(pathToFileURL(resolve(kit,'app/cli.mjs')));
    await initialize(resolve(kit,'app'),instance,c,json(privateFile(enroll)),key,cert);
   }else runCommand(kit,['init',resolve(kit,'app'),instance,runtimeConfig,enroll,key,cert]);
   out({initialized:true});
  }else if(action==='init-collector'){
   assertCollector(m);demand(rest.length===1,'init-collector source-config.json');preflight(m,prefix);demand(!existsSync(configFile),'Collector is already configured');const c=json(regular(path(rest[0])));privateFile(path(c.credentialFile));const token=readFileSync(c.credentialFile,'utf8').trim();demand(/^mi_[A-Za-z0-9_-]{43}$/.test(token),'Invalid installation credential');
   const credential=resolve(prefix,'config/installation-token.txt');write(credential,token);let ca=null;if(c.caFile){regular(path(c.caFile));ca=resolve(prefix,'config/ca.pem');write(ca,readFileSync(c.caFile,'utf8'))}const candidate={...c,credentialFile:credential,caFile:ca,stateDirectory:resolve(prefix,'data')};const {clientConfig}=await import('./collector-config.mjs');clientConfig(candidate);write(configFile,candidate);out({initialized:true,connectivity:'not_checked'});
  }else if(action==='install-collector'||action==='configure-application'||action==='revoke-collector'){
   assertPlatform(m);demand(rest.length===(action==='install-collector'?2:1),'Invalid installation management arguments');out(JSON.parse(runCommand(kit,[action,instance,...rest.map((s,i)=>action==='revoke-collector'?s:path(s))])));
  }else if(action==='backup'){
   demand(rest.length===1,'backup new-directory');const dest=path(rest[0]);demand(!dest.startsWith(prefix+'/')||dest.startsWith(resolve(prefix,'backups')+'/'),'Use a new backup directory outside mutable state');
   if(m.role==='platform')out(JSON.parse(runCommand(kit,['snapshot',instance,dest])));
   else{const release=collectorLock(prefix);try{backupCollector(prefix,dest,m);out({backedUp:true})}finally{release()}}
  }else if(action==='restore'){
   demand(rest.length===1,'restore backup-directory into this new, uninitialized installation');const backup=directory(path(rest[0]));
   if(m.role==='platform'){demand(!existsSync(instance),'Instance already exists');runCommand(kit,['restore',backup,instance,resolve(kit,'app')]);const c=json(resolve(instance,'config.json'));atomic(resolve(instance,'config.json'),{...c,node:resolve(kit,'bin/node'),workerd:resolve(kit,'bin/workerd')});}
   else{demand(!existsSync(configFile)&&inventory(resolve(prefix,'data')).length===0,'Collector destination is not empty');const b=json(regular(resolve(backup,'collector-backup.json')));demand(b.format===1&&b.role==='collector'&&JSON.stringify(b.compatibility)===JSON.stringify(m.compatibility),'Incompatible collector backup');const actual=inventory(backup).map(p=>relative(backup,p)).filter(p=>p!=='collector-backup.json').sort();demand(JSON.stringify(actual)===JSON.stringify(Object.keys(b.files).sort()),'Backup inventory mismatch');for(const p of actual){demand(p.startsWith('config/')||p.startsWith('data/'),'Unexpected backup file');demand(sha(resolve(backup,p))===b.files[p],'Backup checksum mismatch')}
    for(const p of actual){const to=resolve(prefix,p);mkdirSync(dirname(to),{recursive:true,mode:0o700});cpSync(resolve(backup,p),to,{errorOnExist:true,force:false})}const c=json(configFile);atomic(configFile,{...c,credentialFile:resolve(prefix,'config/installation-token.txt'),caFile:c.caFile?resolve(prefix,'config/ca.pem'):null,stateDirectory:resolve(prefix,'data')});}
   out({restored:true,credentialsRestored:true,rotationRequiredBeforeProduction:true});
  }else if(action==='switch'){
   demand(rest.length===2,'switch extracted-signed-package new-backup-directory');const source=directory(path(rest[0])),next=verifyKit(source,resolve(prefix,'trusted-signing-public.pem'));sameCompatibility(m,next);const dest=resolve(prefix,'versions',next.releaseId);demand(!existsSync(dest),'Version already installed; use rollback for an installed version');
   const release=m.role==='collector'?collectorLock(prefix):()=>{};try{if(m.role==='platform'){const ready=lock(resolve(instance,'activity.sqlite'));ready();copyKit(source,dest);runCommand(kit,['switch',instance,resolve(dest,'app'),path(rest[1])]);}else{backupCollector(prefix,path(rest[1]),m);copyKit(source,dest);atomic(resolve(prefix,'active.json'),{releaseId:next.releaseId,previous:m.releaseId});}out({switched:true,releaseId:next.releaseId})}finally{release()}
  }else if(action==='rollback'){
   demand(rest.length===2&&/^[a-z0-9-]{1,100}$/.test(rest[0]),'rollback installed-release-id new-backup-directory');const dest=resolve(prefix,'versions',rest[0]),next=verifyKit(dest,resolve(prefix,'trusted-signing-public.pem'));sameCompatibility(m,next);
   if(m.role==='platform')runCommand(kit,['switch',instance,resolve(dest,'app'),path(rest[1])]);else{const release=collectorLock(prefix);try{backupCollector(prefix,path(rest[1]),m);atomic(resolve(prefix,'active.json'),{releaseId:next.releaseId,previous:m.releaseId})}finally{release()}}out({rolledBack:true,currentDataPreserved:true});
  }else if(action==='retire'){
   demand(rest.length===0,'retire takes no arguments');const release=m.role==='collector'?collectorLock(prefix):lock(resolve(instance,'activity.sqlite'));try{write(resolve(prefix,'retired.json'),{retiredAt:new Date().toISOString()});out({retired:true,dataRetained:true})}finally{release()}
  }else throw new Error('Commands: preflight, diagnose, enrollment, init-platform, init-collector, unit, run, once, install-collector, configure-application, revoke-collector, backup, restore, switch, rollback, retire');
 }finally{unlock()}
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
