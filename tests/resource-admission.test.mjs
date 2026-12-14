import test from 'node:test';
import assert from 'node:assert/strict';
import {readMemorySnapshot,assertPlatformMemory,parseMeminfo,MEMORY_POLICY} from '../deploy/test-kit/resources.mjs';
import {unitText,sameCompatibility,sha} from '../deploy/test-kit/policy.mjs';
import {fileURLToPath} from 'node:url';
const M=1024*1024;
test('resource policy changes and legacy budgets cannot cross an existing installation boundary',()=>{
 const base={role:'platform',arch:'amd64',runtime:{node:'24.19.0',workerd:'2026-11-23'},compatibility:{identity:5},queueSchema:1};
 const policy=sha(fileURLToPath(new URL('../deploy/test-kit/resources.json',import.meta.url)));
 const current={...base,compatibility:{...base.compatibility,resourcePolicy:policy}};
 assert.doesNotThrow(()=>sameCompatibility(current,structuredClone(current)));
 assert.throws(()=>sameCompatibility(base,current),/Incompatible/);
 assert.throws(()=>sameCompatibility(current,base),/Incompatible/);
 assert.throws(()=>sameCompatibility(current,{...current,compatibility:{...current.compatibility,resourcePolicy:'different-policy'}}),/Incompatible/);
});
function fixture({membership='/',mountRoot='/',mountPoint='/sys/fs/cgroup',total=954,available=574}={}){
 const files=new Map([
  ['/proc/meminfo',`MemTotal: ${total*1024} kB\nMemAvailable: ${available*1024} kB\n`],
  ['/proc/self/cgroup','0::'+membership+'\n'],
  ['/proc/self/mountinfo',`38 27 0:32 ${mountRoot} ${mountPoint} rw,nosuid,nodev,noexec,relatime - cgroup2 cgroup rw\n`]
 ]);
 const group=(path,max='max',current=32,inactive=0)=>{
  files.set(path+'/memory.max',max==='max'?'max\n':String(max*M)+'\n');
  files.set(path+'/memory.current',String(current*M)+'\n');
  files.set(path+'/memory.stat',`anon ${current*M}\nfile ${inactive*M}\ninactive_file ${inactive*M}\n`);
 };
 const read=path=>{if(!files.has(path)){const error=Error('ENOENT '+path);error.code='ENOENT';throw error}return files.get(path)};
 return {files,group,read,snapshot:()=>readMemorySnapshot(read)};
}

test('954 MiB host is admitted separately from a 512 MiB cgroup without claiming capacity',()=>{
 const f=fixture();f.group('/sys/fs/cgroup',512,48);
 const r=assertPlatformMemory(f.snapshot(),{phase:'build'});
 assert.equal(r.hostMemoryMiB,954);assert.equal(r.availableMemoryMiB,574);assert.equal(r.cgroupLimitMiB,512);
 assert.equal(r.admitted,true);assert.equal(r.capacityValidated,false);
 assert.equal(r.snapshot.cgroup.ancestors[0].observedMax,String(512*M));
});
test('memory admission requires an explicit known phase before probing the machine',()=>{
 for(const options of [undefined,null,{},[],{phase:'serve'},{phase:'build',force:true}]){
  assert.throws(()=>assertPlatformMemory(undefined,options),/explicit build or runtime phase required/);
 }
});
test('the reported 954/574 MiB VPS can build but cannot pass runtime admission',()=>{
 const f=fixture();f.group('/sys/fs/cgroup',512,48);
 const build=assertPlatformMemory(f.snapshot(),{phase:'build'});
 assert.equal(build.phase,'build');assert.equal(build.status,'experimental-admission');assert.equal(build.capacityValidated,false);
 assert.throws(()=>assertPlatformMemory(f.snapshot(),{phase:'runtime'}),error=>{
  assert.match(error.message,/refused for runtime/);
  assert.match(error.message,/host MemAvailable below 768 MiB/);
  assert.match(error.message,/cgroup limit below 768 MiB/);
  assert.equal(error.report.phase,'runtime');assert.equal(error.report.admitted,false);assert.equal(error.report.capacityValidated,false);
  assert.equal(error.report.requirements.minimumCgroupAvailableEstimateMiB,512);return true;
 });
 // Removing the build cgroup limit does not remove runtime host admission.
 f.group('/sys/fs/cgroup');
 assert.throws(()=>assertPlatformMemory(f.snapshot(),{phase:'runtime'}),/host MemAvailable below 768 MiB/);
});
test('runtime separately requires 900 MiB physical, 768 MiB host available and limit, and 512 MiB estimated available',()=>{
 const f=fixture({available:768});f.group('/sys/fs/cgroup',768,256);
 const r=assertPlatformMemory(f.snapshot(),{phase:'runtime'});
 assert.equal(r.admitted,true);assert.equal(r.phase,'runtime');assert.equal(r.status,'experimental-admission');assert.equal(r.capacityValidated,false);
 assert.equal(r.cgroupAvailableEstimateMiB,512);assert.equal(r.requirements.serviceMemoryMaxMiB,768);
 for(const [settings,message] of [[{total:899,available:768},/host total below 900 MiB/],[{available:767},/host MemAvailable below 768 MiB/]]){
  const low=fixture(settings);low.group('/sys/fs/cgroup',768,256);
  assert.throws(()=>assertPlatformMemory(low.snapshot(),{phase:'runtime'}),message);
 }
 f.group('/sys/fs/cgroup',767,0);
 assert.throws(()=>assertPlatformMemory(f.snapshot(),{phase:'runtime'}),/cgroup limit below 768 MiB/);
 f.group('/sys/fs/cgroup',768,256);
 f.files.set('/sys/fs/cgroup/memory.current',String(256*M+1)+'\n');
 assert.throws(()=>assertPlatformMemory(f.snapshot(),{phase:'runtime'}),/available estimate below 512 MiB/);
 f.files.set('/sys/fs/cgroup/memory.current',String(256*M-1)+'\n');
 assert.equal(assertPlatformMemory(f.snapshot(),{phase:'runtime'}).admitted,true);
});
test('runtime enforces ancestor budgets even when the child alone has enough memory',()=>{
 const f=fixture({membership:'/slice/service',available:800});
 f.group('/sys/fs/cgroup');f.group('/sys/fs/cgroup/slice',768,300);f.group('/sys/fs/cgroup/slice/service',1024,64);
 assert.equal(assertPlatformMemory(f.snapshot(),{phase:'build'}).admitted,true);
 assert.throws(()=>assertPlatformMemory(f.snapshot(),{phase:'runtime'}),/available estimate below 512 MiB at \/sys\/fs\/cgroup\/slice/);
 f.group('/sys/fs/cgroup/slice',767,0);
 assert.throws(()=>assertPlatformMemory(f.snapshot(),{phase:'runtime'}),/cgroup limit below 768 MiB at \/sys\/fs\/cgroup\/slice/);
});
test('host total, available and missing memory values refuse admission independently',()=>{
 for(const [settings,message] of [[{total:899},/host total/],[{available:511},/MemAvailable/]]){
  const f=fixture(settings);f.group('/sys/fs/cgroup');assert.throws(()=>assertPlatformMemory(f.snapshot(),{phase:'build'}),message);
 }
 assert.throws(()=>parseMeminfo('MemTotal: 976896 kB\n'),/MemAvailable/);
 assert.throws(()=>parseMeminfo('MemTotal: 976896 kB\nMemAvailable: 1 kB\nMemAvailable: 2 kB\n'),/duplicate/);
 assert.throws(()=>parseMeminfo('MemTotal: 10 kB\nMemAvailable: 11 kB\n'),/invalid host/);
});
test('cgroup availability counts only inactive file cache and rejects anonymous pressure',()=>{
 const f=fixture();f.group('/sys/fs/cgroup',512,500,420);
 assert.equal(assertPlatformMemory(f.snapshot(),{phase:'build'}).cgroupAvailableEstimateMiB,432);
 f.group('/sys/fs/cgroup',512,500,0);
 // File bytes alone are not accepted as reclaimable: inactive_file remains zero.
 f.files.set('/sys/fs/cgroup/memory.stat','anon 1\nfile 440401920\ninactive_file 0\n');
 assert.throws(()=>assertPlatformMemory(f.snapshot(),{phase:'build'}),/available estimate/);
 f.files.set('/sys/fs/cgroup/memory.stat','file 440401920\n');
 assert.throws(()=>f.snapshot(),/inactive_file/);
});
test('a parent limit or parent pressure cannot be hidden by a larger child budget',()=>{
 const f=fixture({membership:'/system.slice/mily.service'});
 f.group('/sys/fs/cgroup');f.group('/sys/fs/cgroup/system.slice',256,20);f.group('/sys/fs/cgroup/system.slice/mily.service',1024,20);
 assert.throws(()=>assertPlatformMemory(f.snapshot(),{phase:'build'}),/cgroup limit/);
 f.group('/sys/fs/cgroup/system.slice',1024,900,0);
 assert.throws(()=>assertPlatformMemory(f.snapshot(),{phase:'build'}),/available estimate/);
 f.group('/sys/fs/cgroup/system.slice',1024,900,500);
 assert.equal(assertPlatformMemory(f.snapshot(),{phase:'build'}).snapshot.cgroup.ancestors.length,3);
});
test('cache reclamation first pays usage above a lowered cgroup limit',()=>{
 const f=fixture();f.group('/sys/fs/cgroup',512,600,400);
 assert.equal(f.snapshot().cgroup.availableEstimateBytes,312*M);
 assert.throws(()=>assertPlatformMemory(f.snapshot(),{phase:'build'}),/available estimate/);
 f.group('/sys/fs/cgroup',512,600,80);
 assert.equal(f.snapshot().cgroup.availableEstimateBytes,0);
 assert.throws(()=>assertPlatformMemory(f.snapshot(),{phase:'build'}),/available estimate/);
});
test('experimental cgroup availability requires 320 MiB and reports actual resource values on refusal',()=>{
 assert.equal(MEMORY_POLICY.phases.build.minimumCgroupAvailableEstimateMiB,320);
 const f=fixture();f.group('/sys/fs/cgroup',512,192);
 // Byte-level admission must reject just below the threshold, without rounding up.
 f.files.set('/sys/fs/cgroup/memory.current',String(192*M+1)+'\n');
 assert.throws(()=>assertPlatformMemory(f.snapshot(),{phase:'build'}),error=>{
  assert.match(error.message,/available estimate below 320 MiB/);
  assert.match(error.message,/host total=954 MiB, host MemAvailable=574 MiB, cgroup limit=512 MiB, cgroup available estimate=319 MiB/);
  assert.equal(error.report.admitted,false);assert.equal(error.report.capacityValidated,false);
  assert.equal(error.report.snapshot.cgroup.availableEstimateBytes,320*M-1);
  return true;
 });
 f.files.set('/sys/fs/cgroup/memory.current',String(192*M)+'\n');
 const admitted=assertPlatformMemory(f.snapshot(),{phase:'build'});
 assert.equal(admitted.admitted,true);assert.equal(admitted.cgroupAvailableEstimateMiB,320);assert.equal(admitted.capacityValidated,false);
 f.files.set('/sys/fs/cgroup/memory.current',String(192*M-1)+'\n');
 assert.equal(assertPlatformMemory(f.snapshot(),{phase:'build'}).admitted,true);
 const lowHost=fixture({available:511});lowHost.group('/sys/fs/cgroup',512,192);
 assert.throws(()=>assertPlatformMemory(lowHost.snapshot(),{phase:'build'}),error=>{
  assert.match(error.message,/host MemAvailable below 512 MiB/);
  assert.match(error.message,/host MemAvailable=511 MiB/);
  assert.match(error.message,/cgroup available estimate=320 MiB/);
  assert.equal(error.report.availableMemoryMiB,511);return true;
 });
});
test('cgroup mount roots and namespace roots map correctly without traversal',()=>{
 const f=fixture({membership:'/container/one/worker',mountRoot:'/container/one',mountPoint:'/cg'});
 f.group('/cg',512,20);f.group('/cg/worker','max',5);
 const r=assertPlatformMemory(f.snapshot(),{phase:'build'});assert.equal(r.cgroupLimitMiB,512);assert.equal(r.scope,'visible-ancestors-only');
 assert.deepEqual(r.snapshot.cgroup.ancestors.map(a=>a.path),['/cg/worker','/cg']);
 f.files.set('/proc/self/cgroup','0::/../other\n');assert.throws(()=>f.snapshot(),/unsupported cgroup path/);
});
test('a narrower bind mount cannot hide an accessible tighter ancestor',()=>{
 const f=fixture({membership:'/slice/task'});
 f.files.set('/proc/self/mountinfo',f.files.get('/proc/self/mountinfo')+'40 27 0:32 /slice/task /local rw - cgroup2 cgroup rw\n');
 f.group('/sys/fs/cgroup');f.group('/sys/fs/cgroup/slice',256,20);f.group('/sys/fs/cgroup/slice/task',512,20);f.group('/local',512,20);
 assert.throws(()=>assertPlatformMemory(f.snapshot(),{phase:'build'}),/cgroup limit/);
});
test('unlimited budgets require observed max or a verified hierarchy root exemption',()=>{
 const f=fixture();f.group('/sys/fs/cgroup');let r=assertPlatformMemory(f.snapshot(),{phase:'build'});
 assert.equal(r.cgroupLimitMiB,null);assert.equal(r.snapshot.cgroup.ancestors[0].observedMax,'max');
 f.files.delete('/sys/fs/cgroup/memory.max');assert.throws(()=>f.snapshot(),/unavailable/);
 f.files.set('/sys/fs/cgroup/cgroup.controllers','cpuset cpu io memory pids\n');
 r=assertPlatformMemory(f.snapshot(),{phase:'build'});assert.equal(r.snapshot.cgroup.ancestors[0].kind,'hierarchy-root-exempt');
 f.files.set('/sys/fs/cgroup/cgroup.events','populated 1\n');assert.throws(()=>f.snapshot(),/unavailable/);
});
test('unsupported cgroup v1, unmapped membership and missing usage cannot pass',()=>{
 const f=fixture();f.files.set('/proc/self/cgroup','5:memory:/user.slice\n');assert.throws(()=>f.snapshot(),/v2 membership/);
 f.files.set('/proc/self/cgroup','0::/\n');f.files.set('/proc/self/mountinfo','');assert.throws(()=>f.snapshot(),/no cgroup2 mount/);
 const missing=fixture();missing.group('/sys/fs/cgroup',512,30);missing.files.delete('/sys/fs/cgroup/memory.current');
 assert.throws(()=>missing.snapshot(),/ENOENT/);
});
test('unit limits use the explicit experimental profile without changing legacy defaults',()=>{
 assert.equal(MEMORY_POLICY.capacityValidated,false);
 assert.equal(MEMORY_POLICY.phases.build.minimumCgroupLimitMiB,512);
 assert.equal(MEMORY_POLICY.phases.runtime.minimumCgroupLimitMiB,768);
 assert.equal(MEMORY_POLICY.phases.runtime.serviceMemoryMaxMiB,MEMORY_POLICY.phases.runtime.minimumCgroupLimitMiB);
 assert.match(unitText('/srv/mily-platform/current','platform',990,989),/MemoryMax=768M\n/);
 assert.match(unitText('/srv/mily-platform/current','platform',990,989,{resourceProfile:'e022-small-vps'}),/MemoryMax=768M\n/);
 assert.match(unitText('/srv/mily-agent/current','collector',990,989),/MemoryMax=128M\n/);
 assert.throws(()=>unitText('/srv/mily-agent/current','collector',990,989,{resourceProfile:'e022-small-vps'}),/resource profile/);
 assert.throws(()=>unitText('/srv/mily-platform/current','platform',990,989,{resourceProfile:'other'}),/resource profile/);
});
