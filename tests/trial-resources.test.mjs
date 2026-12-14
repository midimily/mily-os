import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,relative} from 'node:path';
import {generateKeyPairSync,sign} from 'node:crypto';
import {assertTrialMemory,assertTrialSite,TRIAL_POLICY} from '../deploy/test-kit/trial-resources.mjs';
import {assertPlatformMemory,readMemorySnapshot} from '../deploy/test-kit/resources.mjs';
import {verifyKit,inventory,sha,unitText,sameCompatibility} from '../deploy/test-kit/policy.mjs';

const M=1024*1024;
function fixture({total=954,available=571,swapTotal=2399,swapFree=2191,membership='/system.slice/mily-trial.service'}={}){
 const files=new Map([
  ['/proc/meminfo',`MemTotal: ${total*1024} kB\nMemAvailable: ${available*1024} kB\nSwapTotal: ${swapTotal*1024} kB\nSwapFree: ${swapFree*1024} kB\n`],
  ['/proc/self/cgroup','0::'+membership+'\n'],
  ['/proc/self/mountinfo','38 27 0:32 / /sys/fs/cgroup rw - cgroup2 cgroup rw\n']
 ]);
 const group=(path,max='max',current=32,inactive=0)=>{
  files.set(path+'/memory.max',max==='max'?'max\n':String(max*M)+'\n');
  files.set(path+'/memory.current',String(current*M)+'\n');
  files.set(path+'/memory.stat',`anon ${current*M}\ninactive_file ${inactive*M}\n`);
  files.set(path+'/memory.swap.max','max\n');
 };
 group('/sys/fs/cgroup');group('/sys/fs/cgroup/system.slice');
 const leaf='/sys/fs/cgroup'+membership;group(leaf,512,48);
 for(const [name,value] of Object.entries({'memory.high':512*M,'memory.swap.max':512*M,'pids.max':256,'cpu.max':'100000 100000'}))files.set(leaf+'/'+name,String(value)+'\n');
 const read=path=>{if(!files.has(path)){const error=Error('ENOENT '+path);error.code='ENOENT';throw error}return files.get(path)};
 return {files,group,leaf,read};
}

test('the reported 954/571 MiB host can enter a bounded trial without claiming native capacity',()=>{
 const f=fixture(),r=assertTrialMemory(f.read);
 assert.equal(r.profile,'e024-small-vps-trial');assert.equal(r.hostMemoryMiB,954);assert.equal(r.availableMemoryMiB,571);
 assert.equal(r.hostSwapFreeMiB,2191);assert.equal(r.cgroupLimitMiB,512);assert.equal(r.cgroupAvailableEstimateMiB,464);
 assert.equal(r.admitted,true);assert.equal(r.capacityValidated,false);assert.equal(r.scope,'visible-ancestors-only');
 assert.throws(()=>assertPlatformMemory(readMemorySnapshot(f.read),{phase:'runtime'}),/host MemAvailable below 768 MiB/);
});
test('trial host headroom differs from the hard limit and uses byte-level boundaries',()=>{
 const f=fixture({total:900,available:256,swapFree:256});assert.equal(assertTrialMemory(f.read).admitted,true);
 f.files.set('/proc/meminfo',f.files.get('/proc/meminfo').replace('MemAvailable: 262144','MemAvailable: 262143'));
 assert.throws(()=>assertTrialMemory(f.read),e=>{assert.equal(e.report.admitted,false);assert.equal(e.report.capacityValidated,false);assert.match(e.message,/MemAvailable below 256/);return true});
 assert.throws(()=>assertTrialMemory(fixture({total:899}).read),/host total below 900/);
 assert.throws(()=>assertTrialMemory(fixture({swapFree:255}).read),/SwapFree below 256/);
});
test('missing or inconsistent swap evidence refuses a trial',()=>{
 const f=fixture();f.files.set('/proc/meminfo',f.files.get('/proc/meminfo').replace(/^SwapFree:.*\n/m,''));
 assert.throws(()=>assertTrialMemory(f.read),/missing or duplicate SwapFree/);
 f.files.set('/proc/meminfo',fixture().files.get('/proc/meminfo')+'SwapFree: 12 kB\n');
 assert.throws(()=>assertTrialMemory(f.read),/duplicate SwapFree/);
 assert.throws(()=>assertTrialMemory(fixture({swapTotal:100,swapFree:256}).read),/invalid host swap/);
});
test('unbounded and incorrectly configured workloads cannot use the trial admission',()=>{
 for(const [name,value,reason] of [
  ['memory.max','max',/memoryMaxBytes/],['memory.max',768*M,/memoryMaxBytes/],['memory.max',512*M-1,/memoryMaxBytes/],
  ['memory.high','max',/memory.high/],['memory.high',512*M-1,/memoryHighBytes/],
  ['memory.swap.max','max',/memory.swap.max/],['memory.swap.max',512*M+1,/memorySwapMaxBytes/],['memory.swap.max',0,/memorySwapMaxBytes/],
  ['pids.max','max',/pids.max/],['pids.max',128,/tasksMax/],
  ['cpu.max','max 100000',/cpu.max/],['cpu.max','50000 100000',/CPU quota/],['cpu.max','200000 100000',/CPU quota/],['cpu.max','0 0',/cpu.max budget/]
 ]){
  const f=fixture();f.files.set(f.leaf+'/'+name,String(value)+'\n');assert.throws(()=>assertTrialMemory(f.read),reason,name+'='+value);
 }
 const equivalent=fixture();equivalent.files.set(equivalent.leaf+'/cpu.max','200000 200000\n');assert.equal(assertTrialMemory(equivalent.read).admitted,true);
});
test('missing controller evidence is not treated as unlimited or zero',()=>{
 for(const name of ['memory.max','memory.current','memory.stat','memory.high','memory.swap.max','cpu.max','pids.max']){
  const f=fixture();f.files.delete(f.leaf+'/'+name);assert.throws(()=>assertTrialMemory(f.read),undefined,name);
 }
 const f=fixture();f.files.set('/proc/self/cgroup','7:memory:/system.slice/mily-trial.service\n');assert.throws(()=>assertTrialMemory(f.read),/v2 membership/);
});
test('visible ancestors can refuse an otherwise correctly bounded trial',()=>{
 const f=fixture();f.group('/sys/fs/cgroup/system.slice',511,0);assert.throws(()=>assertTrialMemory(f.read),/cgroup limit below 512/);
 f.group('/sys/fs/cgroup/system.slice',512,385);assert.throws(()=>assertTrialMemory(f.read),/available estimate below 128/);
 f.group('/sys/fs/cgroup/system.slice',512,384);assert.equal(assertTrialMemory(f.read).admitted,true);
 f.files.set('/sys/fs/cgroup/system.slice/memory.current',String(384*M+1));assert.throws(()=>assertTrialMemory(f.read),/available estimate below 128/);
 f.files.set('/sys/fs/cgroup/system.slice/memory.current',String(384*M));
 f.files.set('/sys/fs/cgroup/system.slice/memory.swap.max',String(512*M-1));assert.throws(()=>assertTrialMemory(f.read),/cgroup swap limit below 512/);
});
test('trial accepts a verified hierarchy root exemption but cannot run in that root',()=>{
 const f=fixture();for(const name of ['memory.max','memory.current','memory.stat','memory.swap.max'])f.files.delete('/sys/fs/cgroup/'+name);
 f.files.set('/sys/fs/cgroup/cgroup.controllers','cpu io memory pids\n');assert.equal(assertTrialMemory(f.read).admitted,true);
 f.files.set('/proc/self/cgroup','0::/\n');assert.throws(()=>assertTrialMemory(f.read),/actual bounded workload cgroup/);
});
test('trial stays on HTTPS IPv4 loopback, including after a restored config is checked',()=>{
 const config={listenHost:'127.0.0.1',origin:'https://127.0.0.1:18443',port:18443};
 assert.doesNotThrow(()=>assertTrialSite(config));
 for(const change of [{listenHost:'0.0.0.0'},{origin:'http://127.0.0.1:18443'},{origin:'https://vite-ai.com:18443'},{origin:'https://127.0.0.1:18444'},{origin:'https://name@127.0.0.1:18443'},{origin:'https://127.0.0.1:18443/extra'},{origin:'https://127.0.0.1:18443/?token=x'}])assert.throws(()=>assertTrialSite({...config,...change}),/trial/);
});

function signedFixture(t){
 const base=realpathSync(mkdtempSync(resolve(tmpdir(),'mily-trial-kit-'))),dir=resolve(base,'kit');mkdirSync(dir);mkdirSync(resolve(dir,'tools'));
 const pair=generateKeyPairSync('ed25519'),key=resolve(base,'public.pem');writeFileSync(key,pair.publicKey.export({type:'spki',format:'pem'}));
 writeFileSync(resolve(dir,'tools/trial-resources.json'),readFileSync(new URL('../deploy/test-kit/trial-resources.json',import.meta.url)));
 const m={format:1,role:'platform',debian:'12',arch:'amd64',targetVersion:'0.1.0-alpha.1',version:'0.1.0-alpha.1-test.e024',releaseId:'e024-test-fixture',runtime:{node:'24.19.0',workerd:'2026-11-23'},compatibility:{identity:5,resourcePolicy:sha(resolve(dir,'tools/trial-resources.json'))},queueSchema:1,trust:'prebuilt-test',productionReady:false,resourceProfile:TRIAL_POLICY.profile};
 const seal=()=>{writeFileSync(resolve(dir,'kit.json'),JSON.stringify(m));const sums=inventory(dir).filter(p=>!['SHA256SUMS','SHA256SUMS.sig'].includes(relative(dir,p))).map(p=>sha(p)+'  '+relative(dir,p)).sort().join('\n')+'\n';writeFileSync(resolve(dir,'SHA256SUMS'),sums);writeFileSync(resolve(dir,'SHA256SUMS.sig'),sign(null,Buffer.from(sums),pair.privateKey))};
 t.after(()=>rmSync(base,{recursive:true,force:true}));seal();return {dir,key,m,seal};
}
test('a signed E024 kit binds the explicit trial profile and exact policy bytes',t=>{
 const f=signedFixture(t);assert.equal(verifyKit(f.dir,f.key).resourceProfile,TRIAL_POLICY.profile);
 f.m.compatibility.resourcePolicy='0'.repeat(64);f.seal();assert.throws(()=>verifyKit(f.dir,f.key),/compatibility mismatch/);
 f.m.compatibility.resourcePolicy=sha(resolve(f.dir,'tools/trial-resources.json'));f.m.resourceProfile='e022-small-vps';f.seal();assert.throws(()=>verifyKit(f.dir,f.key),/trial resource profile/);
 f.m.resourceProfile=TRIAL_POLICY.profile;writeFileSync(resolve(f.dir,'tools/trial-resources.json'),JSON.stringify({...TRIAL_POLICY,memoryMaxMiB:768}));f.m.compatibility.resourcePolicy=sha(resolve(f.dir,'tools/trial-resources.json'));f.seal();assert.throws(()=>verifyKit(f.dir,f.key),/compatibility mismatch/);
});
test('a trial manifest cannot impersonate a legacy package or another platform',t=>{
 const f=signedFixture(t),base=structuredClone(f.m);
 for(const change of [{version:'0.1.0-alpha.1-test.e021'},{version:'0.1.0-alpha.1-test.e022',trust:'local-build'},{trust:'local-build'},{role:'collector'},{debian:'13'},{productionReady:true}]){
  Object.assign(f.m,base,change);f.seal();assert.throws(()=>verifyKit(f.dir,f.key),/Unsupported test kit|Unexpected resource profile/);
 }
});
test('trial compatibility refuses legacy resource semantics',t=>{
 const f=signedFixture(t),next=structuredClone(f.m);assert.doesNotThrow(()=>sameCompatibility(f.m,next));
 next.compatibility.resourcePolicy=sha(new URL('../deploy/test-kit/resources.json',import.meta.url));assert.throws(()=>sameCompatibility(f.m,next),/Incompatible/);
});
test('trial unit is bounded and stops after one hour without restart or boot enablement',()=>{
 const unit=unitText('/srv/mily-e024/current','platform',990,989,{resourceProfile:TRIAL_POLICY.profile});
 for(const line of ['MemoryAccounting=yes','MemoryHigh=512M','MemoryMax=512M','MemorySwapMax=512M','CPUQuota=100%','TasksMax=256','RuntimeMaxSec=3600','Restart=no','TimeoutStopSec=15','KillMode=control-group'])assert.ok(unit.includes('\n'+line+'\n'),line);
 assert.ok(!unit.includes('[Install]'));assert.ok(!unit.includes('WantedBy='));assert.ok(!unit.includes('Restart=on-failure'));
 assert.throws(()=>unitText('/srv/mily-e024/current','collector',990,989,{resourceProfile:TRIAL_POLICY.profile}),/resource profile/);
 const legacy=unitText('/srv/mily-platform/current','platform',990,989,{resourceProfile:'e022-small-vps'});
 assert.match(legacy,/MemoryMax=768M/);assert.match(legacy,/Restart=on-failure/);assert.match(legacy,/WantedBy=multi-user.target/);
});
