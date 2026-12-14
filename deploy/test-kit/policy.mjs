import {readFileSync,lstatSync,readdirSync,realpathSync,statfsSync,existsSync,openSync,readSync,closeSync} from 'node:fs';
import {resolve,relative,dirname} from 'node:path';
import {createHash,verify} from 'node:crypto';
import {totalmem} from 'node:os';
import {assertPlatformMemory,MEMORY_POLICY} from './resources.mjs';
import {assertTrialMemory,TRIAL_POLICY} from './trial-resources.mjs';
export const isTrialKit=m=>m.version==='0.1.0-alpha.1-test.e024';
export const demand=(ok,message)=>{if(!ok)throw new Error(message)};
export const json=p=>JSON.parse(readFileSync(p,'utf8'));
const hashBuffer=Buffer.alloc(64*1024);
export function sha(p){const h=createHash('sha256'),buffer=hashBuffer,fd=openSync(p,'r');try{let size;while((size=readSync(fd,buffer,0,buffer.length,null))>0)h.update(buffer.subarray(0,size));return h.digest('hex')}finally{closeSync(fd)}}
export function regular(p){const s=lstatSync(p);demand(s.isFile()&&!s.isSymbolicLink(),'Regular file required');return p}
export function directory(p){demand(resolve(p)===p&&realpathSync(p)===p&&lstatSync(p).isDirectory(),'Real absolute directory required');return p}
export function path(p){demand(typeof p==='string'&&resolve(p)===p&&/^\/[A-Za-z0-9_./-]+$/.test(p)&&p!=='/','Safe absolute path without spaces required');return p}
export function inventory(dir){return readdirSync(dir,{withFileTypes:true}).flatMap(e=>{const p=resolve(dir,e.name);demand(!e.isSymbolicLink(),'Package symlink refused');return e.isDirectory()?inventory(p):[regular(p)]})}
export function verifyKit(dir,key){
 directory(dir);const sums=readFileSync(regular(resolve(dir,'SHA256SUMS'))),signature=readFileSync(regular(resolve(dir,'SHA256SUMS.sig')));
 demand(verify(null,sums,readFileSync(regular(key)),signature),'Untrusted package signature');
 const entries=sums.toString().trimEnd().split('\n').map(l=>{const m=/^([a-f0-9]{64})  ([A-Za-z0-9_.\/-]+)$/.exec(l);demand(m&&!m[2].startsWith('/')&&!m[2].split('/').some(p=>p==='..'||p==='.'),'Unsafe checksum path');return{file:m[2],hash:m[1]}});
 demand(new Set(entries.map(e=>e.file)).size===entries.length,'Duplicate checksum path');
 const actual=inventory(dir).map(p=>relative(dir,p)).filter(p=>!['SHA256SUMS','SHA256SUMS.sig'].includes(p)).sort();demand(JSON.stringify(actual)===JSON.stringify(entries.map(e=>e.file).sort()),'Package file inventory mismatch');
 for(const e of entries)demand(sha(resolve(dir,e.file))===e.hash,'Package checksum mismatch');
 const m=json(resolve(dir,'kit.json'));demand(m.format===1&&['platform','collector'].includes(m.role)&&m.arch==='amd64'&&m.targetVersion==='0.1.0-alpha.1'&&(m.version==='0.1.0-alpha.1-test.e021'||(m.version==='0.1.0-alpha.1-test.e022'&&m.role==='platform'&&m.trust==='local-build')||(isTrialKit(m)&&m.role==='platform'&&m.trust==='prebuilt-test'&&m.debian==='12'&&m.productionReady===false))&&/^[a-z0-9-]{1,100}$/.test(m.releaseId)&&m.runtime.node==='24.19.0'&&m.queueSchema===1,'Unsupported test kit');
 demand(m.role==='collector'||m.runtime.workerd==='2026-11-23','Unsupported workerd');
 if(isTrialKit(m)){
  demand(m.resourceProfile===TRIAL_POLICY.profile,'Unsupported trial resource profile');
  const policyHash=sha(regular(resolve(dir,'tools/trial-resources.json')));
  demand(m.compatibility?.resourcePolicy===policyHash&&policyHash===sha(new URL('./trial-resources.json',import.meta.url)),'Trial resource compatibility mismatch');
 }else demand(m.resourceProfile===undefined,'Unexpected resource profile for legacy kit');
 return m;
}
export function parseOS(text){const fields=Object.fromEntries(text.split('\n').filter(l=>/^[A-Z_]+=[^\n]*$/.test(l)).map(l=>{const n=l.indexOf('=');return[l.slice(0,n),l.slice(n+1).replace(/^"|"$/g,'')]}));return{id:fields.ID,version:fields.VERSION_ID}}
export function checkHost(role,os,arch){demand(arch==='x64','Linux amd64 runtime required');demand(os.id==='debian'&&os.version===(role==='platform'?'12':'13'),'Expected Debian '+(role==='platform'?'12':'13')+' for this package role')}
export function preflight(m,parent){
 demand(process.platform==='linux','Linux required');checkHost(m.role,parseOS(readFileSync('/etc/os-release','utf8')),process.arch);demand(process.getuid()!==0,'Dedicated non-root user required');
 if(m.role==='platform'){const ca='/etc/ssl/certs/ca-certificates.crt';demand(existsSync(ca),'Install Debian ca-certificates before platform installation');demand(readFileSync(regular(ca),'utf8').includes('-----BEGIN CERTIFICATE-----'),'System CA certificates are empty or invalid')}

 const free=statfsSync(directory(parent),{bigint:true});demand(free.bavail*free.bsize>=1073741824n,'At least 1 GiB free disk required for this installation test');
 const memory=isTrialKit(m)?assertTrialMemory():m.role==='platform'&&m.version==='0.1.0-alpha.1-test.e022'?assertPlatformMemory(undefined,{phase:'runtime'}):null;
 if(!memory)demand(totalmem()>=(m.role==='platform'?1024:256)*1024*1024,'Insufficient host memory for installation test');
 return{os:'debian',version:m.role==='platform'?'12':'13',arch:'amd64',freeDiskMiB:Number(free.bavail*free.bsize/1048576n),hostMemoryMiB:memory?.hostMemoryMiB??Math.floor(totalmem()/1048576),...(memory?{memory}:{}),capacityValidated:false};
}
export function privateFile(p){regular(p);demand(realpathSync(p)===p&&(lstatSync(p).mode&0o077)===0,'Private 0600 file required');return p}
export function sameCompatibility(a,b){demand(a.role===b.role&&a.arch===b.arch&&JSON.stringify(a.runtime)===JSON.stringify(b.runtime)&&JSON.stringify(a.compatibility)===JSON.stringify(b.compatibility)&&a.queueSchema===b.queueSchema,'Incompatible test package; no migration supported')}
export function unitText(prefix,role,uid,gid,options={}){
 path(prefix);demand(['platform','collector'].includes(role)&&Number.isInteger(uid)&&uid>0&&Number.isInteger(gid)&&gid>=0,'Invalid service identity');
 demand(Object.keys(options).every(k=>k==='resourceProfile')&&(options.resourceProfile===undefined||(role==='platform'&&[MEMORY_POLICY.profile,TRIAL_POLICY.profile].includes(options.resourceProfile))),'Invalid unit resource profile');
 if(options.resourceProfile===TRIAL_POLICY.profile){
  const p=TRIAL_POLICY;
  return `[Unit]\nDescription=Mily platform bounded experimental trial\nAfter=network-online.target\nWants=network-online.target\n\n[Service]\nType=simple\nUser=${uid}\nGroup=${gid}\nWorkingDirectory=${prefix}\nExecStart=${prefix}/milyctl run\nRestart=no\nRuntimeMaxSec=${p.runtimeMaxSec}\nTimeoutStopSec=15\nKillMode=control-group\nUMask=0077\nNoNewPrivileges=yes\nPrivateTmp=yes\nProtectSystem=strict\nProtectHome=read-only\nProtectKernelTunables=yes\nProtectKernelModules=yes\nProtectControlGroups=yes\nRestrictSUIDSGID=yes\nLockPersonality=yes\nCapabilityBoundingSet=\nRestrictAddressFamilies=AF_UNIX AF_INET AF_INET6\nReadWritePaths=${prefix}/instance\nMemoryAccounting=yes\nMemoryHigh=${p.memoryHighMiB}M\nMemoryMax=${p.memoryMaxMiB}M\nMemorySwapMax=${p.memorySwapMaxMiB}M\nCPUQuota=${p.cpuQuotaPercent}%\nTasksMax=${p.tasksMax}\nStandardOutput=journal\nStandardError=journal\n`;
 }
 const memoryMax=role==='collector'?'128M':options.resourceProfile===MEMORY_POLICY.profile?MEMORY_POLICY.phases.runtime.serviceMemoryMaxMiB+'M':'768M';
 return `[Unit]\nDescription=Mily ${role} isolated VPS test\nAfter=network-online.target\nWants=network-online.target\n\n[Service]\nType=simple\nUser=${uid}\nGroup=${gid}\nWorkingDirectory=${prefix}\nExecStart=${prefix}/milyctl run\nRestart=on-failure\nRestartSec=10\nTimeoutStopSec=15\nKillMode=control-group\nUMask=0077\nNoNewPrivileges=yes\nPrivateTmp=yes\nProtectSystem=strict\nProtectHome=read-only\nProtectKernelTunables=yes\nProtectKernelModules=yes\nProtectControlGroups=yes\nRestrictSUIDSGID=yes\nLockPersonality=yes\nCapabilityBoundingSet=\nRestrictAddressFamilies=AF_UNIX AF_INET AF_INET6\nReadWritePaths=${prefix}/${role==='platform'?'instance':'data'}\nMemoryMax=${memoryMax}\nCPUQuota=${role==='platform'?'100%':'10%'}\nTasksMax=${role==='platform'?128:32}\nStandardOutput=journal\nStandardError=journal\n\n[Install]\nWantedBy=multi-user.target\n`;
}
