import {readFileSync} from 'node:fs';
import {posix} from 'node:path';
import {readMemorySnapshot} from './resources.mjs';

const MiB=1024*1024;
const requireValue=(ok,message)=>{if(!ok)throw Error('Trial resource admission: '+message)};
export const TRIAL_POLICY=Object.freeze(JSON.parse(readFileSync(new URL('./trial-resources.json',import.meta.url),'utf8')));
const expected={format:1,profile:'e024-small-vps-trial',status:'experimental-runtime-trial',capacityValidated:false,
 minimumHostTotalMiB:900,minimumHostAvailableMiB:256,minimumHostSwapFreeMiB:256,minimumCgroupAvailableEstimateMiB:128,
 memoryHighMiB:512,memoryMaxMiB:512,memorySwapMaxMiB:512,cpuQuotaPercent:100,tasksMax:256,runtimeMaxSec:3600};
requireValue(Object.entries(expected).every(([key,value])=>TRIAL_POLICY[key]===value),'unsupported policy');

function number(text,label){
 const raw=text.trim();requireValue(/^\d+$/.test(raw),'invalid '+label);
 const value=Number(raw);requireValue(Number.isSafeInteger(value)&&value>=0,'out-of-range '+label);return value;
}
function meminfoField(text,name){
 const entries=[...text.matchAll(new RegExp('^'+name+':\\s+(\\d+)\\s+kB\\s*$','gm'))];
 requireValue(entries.length===1,'missing or duplicate '+name);
 const value=number(entries[0][1],name)*1024;requireValue(Number.isSafeInteger(value),'out-of-range '+name);return value;
}

// All workload entry points call this inside their actual bounded unit. Read-only
// diagnostics may be run outside it, but never substitute for this admission.
export function assertTrialMemory(readText=p=>readFileSync(p,'utf8')){
 const p=TRIAL_POLICY,snapshot=readMemorySnapshot(readText),{host,cgroup}=snapshot;
 const meminfo=readText('/proc/meminfo'),swapTotal=meminfoField(meminfo,'SwapTotal'),swapFree=meminfoField(meminfo,'SwapFree');
 requireValue(swapFree<=swapTotal,'invalid host swap values');
 const leaf=cgroup.ancestors[0];
 requireValue(leaf.kind==='memory-controller','an actual bounded workload cgroup is required');
 const read=name=>readText(posix.join(leaf.path,name));
 const controls={memoryMaxBytes:leaf.limitBytes,memoryHighBytes:number(read('memory.high'),'memory.high'),
  memorySwapMaxBytes:number(read('memory.swap.max'),'memory.swap.max'),tasksMax:number(read('pids.max'),'pids.max')};
 const cpu=read('cpu.max').trim().split(/\s+/);
 requireValue(cpu.length===2,'invalid cpu.max');
 controls.cpuQuota=number(cpu[0],'cpu.max quota');controls.cpuPeriod=number(cpu[1],'cpu.max period');
 requireValue(controls.cpuPeriod>0&&controls.cpuQuota>0,'invalid cpu.max budget');
 const failures=[];
 if(host.totalBytes<p.minimumHostTotalMiB*MiB)failures.push('host total below '+p.minimumHostTotalMiB+' MiB');
 if(host.availableBytes<p.minimumHostAvailableMiB*MiB)failures.push('host MemAvailable below '+p.minimumHostAvailableMiB+' MiB');
 if(swapFree<p.minimumHostSwapFreeMiB*MiB)failures.push('host SwapFree below '+p.minimumHostSwapFreeMiB+' MiB');
 for(const [key,value] of Object.entries({memoryMaxBytes:p.memoryMaxMiB*MiB,memoryHighBytes:p.memoryHighMiB*MiB,memorySwapMaxBytes:p.memorySwapMaxMiB*MiB,tasksMax:p.tasksMax})){
  if(controls[key]!==value)failures.push('workload '+key+' must equal '+value);
 }
 if(controls.cpuQuota/controls.cpuPeriod!==p.cpuQuotaPercent/100)failures.push('workload CPU quota must equal '+p.cpuQuotaPercent+'%');
 for(const ancestor of cgroup.ancestors){
  if(ancestor.kind==='hierarchy-root-exempt')continue;
  if(ancestor.limitBytes!==null&&ancestor.limitBytes<p.memoryMaxMiB*MiB)failures.push('cgroup limit below '+p.memoryMaxMiB+' MiB at '+ancestor.path);
  if(ancestor.availableEstimateBytes!==null&&ancestor.availableEstimateBytes<p.minimumCgroupAvailableEstimateMiB*MiB)failures.push('cgroup available estimate below '+p.minimumCgroupAvailableEstimateMiB+' MiB at '+ancestor.path);
  const rawSwap=readText(posix.join(ancestor.path,'memory.swap.max')).trim();
  if(rawSwap!=='max'&&number(rawSwap,'ancestor memory.swap.max')<p.memorySwapMaxMiB*MiB)failures.push('cgroup swap limit below '+p.memorySwapMaxMiB+' MiB at '+ancestor.path);
 }
 const report={profile:p.profile,phase:'runtime-trial',status:p.status,admitted:failures.length===0,capacityValidated:false,
  requirements:p,hostMemoryMiB:Math.floor(host.totalBytes/MiB),availableMemoryMiB:Math.floor(host.availableBytes/MiB),
  hostSwapFreeMiB:Math.floor(swapFree/MiB),cgroupLimitMiB:cgroup.limitBytes===null?null:Math.floor(cgroup.limitBytes/MiB),
  cgroupAvailableEstimateMiB:cgroup.availableEstimateBytes===null?null:Math.floor(cgroup.availableEstimateBytes/MiB),
  controls,scope:cgroup.scope,failures,snapshot};
 if(failures.length){const error=Error('Trial resource admission refused: '+failures.join('; '));error.report=report;throw error;}
 return report;
}

export function assertTrialSite(config){
 requireValue(config.listenHost==='127.0.0.1','trial service must listen on IPv4 loopback');
 const origin=new URL(config.origin);
 requireValue(origin.protocol==='https:'&&origin.hostname==='127.0.0.1'&&Number(origin.port||443)===config.port&&origin.username===''&&origin.password===''&&origin.pathname==='/'&&origin.search===''&&origin.hash==='','trial origin must be HTTPS IPv4 loopback on the configured port');
}
