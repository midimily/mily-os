import {readFileSync} from 'node:fs';
import {posix} from 'node:path';

const MiB=1024*1024;
const requireValue=(ok,message)=>{if(!ok)throw Error('Memory admission: '+message)};
export const MEMORY_POLICY=Object.freeze(JSON.parse(readFileSync(new URL('./resources.json',import.meta.url),'utf8')));
requireValue(MEMORY_POLICY.format===2&&MEMORY_POLICY.profile==='e022-small-vps'&&MEMORY_POLICY.status==='experimental-admission'&&MEMORY_POLICY.capacityValidated===false,'invalid policy');
requireValue(MEMORY_POLICY.phases&&Object.keys(MEMORY_POLICY.phases).sort().join(',')==='build,runtime','invalid policy phases');
for(const phase of ['build','runtime']){
 const policy=MEMORY_POLICY.phases[phase];
 requireValue(policy?.status==='experimental-admission'&&policy.capacityValidated===false,'invalid '+phase+' policy');
 for(const key of ['minimumHostTotalMiB','minimumHostAvailableMiB','minimumCgroupLimitMiB','minimumCgroupAvailableEstimateMiB'])requireValue(Number.isSafeInteger(policy[key])&&policy[key]>0,'invalid '+phase+' threshold '+key);
 Object.freeze(policy);
}
requireValue(MEMORY_POLICY.phases.runtime.serviceMemoryMaxMiB===MEMORY_POLICY.phases.runtime.minimumCgroupLimitMiB,'runtime service limit must match runtime cgroup requirement');
Object.freeze(MEMORY_POLICY.phases);

function bytes(text,label){
 const s=text.trim();requireValue(/^\d+$/.test(s),'invalid '+label);
 const value=Number(s);requireValue(Number.isSafeInteger(value)&&value>=0,'out-of-range '+label);return value;
}
function absoluteKernelPath(value){
 requireValue(value.startsWith('/')&&!value.includes('\0')&&!value.includes('\n')&&!value.split('/').some(p=>p==='.'||p==='..'),'unsupported cgroup path');
 return posix.normalize(value);
}
function unescapeMount(value){return value.replace(/\\(040|011|012|134)/g,(_,code)=>String.fromCharCode(parseInt(code,8)))}
const within=(parent,child)=>parent==='/'||child===parent||child.startsWith(parent+'/');
function optional(readText,path){try{return readText(path)}catch(e){if(e.code==='ENOENT')return null;throw e}}

export function parseMeminfo(text){
 const fields={};
 for(const name of ['MemTotal','MemAvailable']){
  const matches=[...text.matchAll(new RegExp('^'+name+':\\s+(\\d+)\\s+kB\\s*$','gm'))];
  requireValue(matches.length===1,'missing or duplicate '+name);
  fields[name]=bytes(matches[0][1],name)*1024;requireValue(Number.isSafeInteger(fields[name]),'out-of-range '+name);
 }
 requireValue(fields.MemTotal>0&&fields.MemAvailable<=fields.MemTotal,'invalid host memory values');
 return {totalBytes:fields.MemTotal,availableBytes:fields.MemAvailable};
}

export function readMemorySnapshot(readText=p=>readFileSync(p,'utf8')){
 const host=parseMeminfo(readText('/proc/meminfo'));
 const memberships=readText('/proc/self/cgroup').split('\n').filter(line=>line.startsWith('0::'));
 requireValue(memberships.length===1,'cgroup v2 membership unavailable; v1 is not supported by this test profile');
 const membership=absoluteKernelPath(memberships[0].slice(3));
 const mounts=[];
 for(const line of readText('/proc/self/mountinfo').trim().split('\n')){
  const split=line.indexOf(' - ');if(split<0)continue;
  const right=line.slice(split+3).split(' ');if(right[0]!=='cgroup2')continue;
  const left=line.slice(0,split).split(' ');requireValue(left.length>=6,'invalid cgroup2 mountinfo');
  const root=absoluteKernelPath(unescapeMount(left[3])),point=absoluteKernelPath(unescapeMount(left[4]));
  if(within(root,membership))mounts.push({root,point});
 }
 // Prefer the broadest visible mount so a more specific bind mount cannot hide
 // a tighter, readable parent limit. Namespace-invisible ancestors stay unknown.
 mounts.sort((a,b)=>a.root.length-b.root.length||a.point.length-b.point.length);
 requireValue(mounts.length>0,'no cgroup2 mount maps to current membership');
 const mount=mounts[0],leaf=posix.join(mount.point,posix.relative(mount.root,membership));
 const ancestors=[];
 for(let path=leaf;;path=posix.dirname(path)){
  requireValue(within(mount.point,path),'cgroup traversal escaped the mount');
  const max=optional(readText,posix.join(path,'memory.max'));
  if(max===null){
   // Kernel memory.current/max exist only on non-root cgroups. An actual
   // hierarchy root has neither memory.max nor cgroup.events, while its memory
   // controller must be observable. Other missing files are not unlimited.
   const controllers=optional(readText,posix.join(path,'cgroup.controllers'));
   const events=optional(readText,posix.join(path,'cgroup.events'));
   requireValue(path===mount.point&&mount.root==='/'&&controllers?.trim().split(/\s+/).includes('memory')&&events===null,'memory.max unavailable at '+path);
   ancestors.push({path,kind:'hierarchy-root-exempt',observedMax:null,limitBytes:null,currentBytes:null,inactiveFileBytes:null,availableEstimateBytes:null});
  }else{
   const raw=max.trim(),limit=raw==='max'?null:bytes(raw,'memory.max');
   const current=bytes(readText(posix.join(path,'memory.current')),'memory.current');
   const stat=readText(posix.join(path,'memory.stat'));
   const inactive=[...stat.matchAll(/^inactive_file\s+(\d+)\s*$/gm)];
   requireValue(inactive.length===1,'inactive_file unavailable or duplicated at '+path);
   const inactiveFile=bytes(inactive[0][1],'inactive_file');
   // A lowered limit can temporarily sit below current usage. Reclaimed cache
   // must first pay that excess before it becomes headroom for a new workload.
   const available=limit===null?null:Math.min(limit,Math.max(0,limit-current+Math.min(current,inactiveFile)));
   ancestors.push({path,kind:'memory-controller',observedMax:raw,limitBytes:limit,currentBytes:current,inactiveFileBytes:inactiveFile,availableEstimateBytes:available});
  }
  if(path===mount.point)break;
 }
 const limited=ancestors.filter(a=>a.limitBytes!==null);
 return {host,cgroup:{version:2,membership,mountRoot:mount.root,mountPoint:mount.point,scope:'visible-ancestors-only',ancestors,
  limitBytes:limited.length?Math.min(...limited.map(a=>a.limitBytes)):null,
  availableEstimateBytes:limited.length?Math.min(...limited.map(a=>a.availableEstimateBytes)):null}};
}

export function assertPlatformMemory(snapshot,options){
 requireValue(options&&typeof options==='object'&&!Array.isArray(options)&&Object.keys(options).length===1&&['build','runtime'].includes(options.phase),'explicit build or runtime phase required');
 const phase=options.phase,policy=MEMORY_POLICY.phases[phase];
 if(snapshot===undefined)snapshot=readMemorySnapshot();
 const {host,cgroup}=snapshot;
 requireValue(host&&Number.isSafeInteger(host.totalBytes)&&host.totalBytes>0&&Number.isSafeInteger(host.availableBytes)&&host.availableBytes>=0&&host.availableBytes<=host.totalBytes,'invalid host snapshot');
 requireValue(cgroup?.version===2&&Array.isArray(cgroup.ancestors)&&cgroup.ancestors.length>0,'cgroup snapshot unavailable');
 const failures=[];
 if(host.totalBytes<policy.minimumHostTotalMiB*MiB)failures.push('host total below '+policy.minimumHostTotalMiB+' MiB');
 if(host.availableBytes<policy.minimumHostAvailableMiB*MiB)failures.push('host MemAvailable below '+policy.minimumHostAvailableMiB+' MiB');
 for(const item of cgroup.ancestors){
  requireValue(item.kind==='memory-controller'||item.kind==='hierarchy-root-exempt','unknown cgroup evidence');
  if(item.kind==='hierarchy-root-exempt')continue;
  requireValue(item.observedMax==='max'||/^\d+$/.test(item.observedMax),'unobserved memory.max');
  requireValue(Number.isSafeInteger(item.currentBytes)&&item.currentBytes>=0&&Number.isSafeInteger(item.inactiveFileBytes)&&item.inactiveFileBytes>=0,'incomplete cgroup usage');
  if(item.limitBytes===null){requireValue(item.observedMax==='max','unlimited cgroup not observed');continue;}
  requireValue(Number.isSafeInteger(item.limitBytes)&&item.limitBytes>=0&&Number.isSafeInteger(item.availableEstimateBytes)&&item.availableEstimateBytes>=0,'invalid cgroup budget');
  if(item.limitBytes<policy.minimumCgroupLimitMiB*MiB)failures.push('cgroup limit below '+policy.minimumCgroupLimitMiB+' MiB at '+item.path);
  if(item.availableEstimateBytes<policy.minimumCgroupAvailableEstimateMiB*MiB)failures.push('cgroup available estimate below '+policy.minimumCgroupAvailableEstimateMiB+' MiB at '+item.path);
 }
 const report={profile:MEMORY_POLICY.profile,phase,status:policy.status,requirements:policy,admitted:failures.length===0,capacityValidated:false,
  hostMemoryMiB:Math.floor(host.totalBytes/MiB),availableMemoryMiB:Math.floor(host.availableBytes/MiB),
  cgroupLimitMiB:cgroup.limitBytes===null?null:Math.floor(cgroup.limitBytes/MiB),
  cgroupAvailableEstimateMiB:cgroup.availableEstimateBytes===null?null:Math.floor(cgroup.availableEstimateBytes/MiB),
  estimateBasis:'headroom plus inactive_file, capped at limit; not reserved memory',scope:cgroup.scope,failures,snapshot};
 if(failures.length){
  const cgroupValue=value=>value===null?'unlimited in visible hierarchy':value+' MiB';
  const observed='host total='+report.hostMemoryMiB+' MiB, host MemAvailable='+report.availableMemoryMiB+' MiB, cgroup limit='+cgroupValue(report.cgroupLimitMiB)+', cgroup available estimate='+cgroupValue(report.cgroupAvailableEstimateMiB);
  const error=Error('Memory admission refused for '+phase+': '+failures.join('; ')+'; observed '+observed);error.report=report;throw error;
 }
 return report;
}
