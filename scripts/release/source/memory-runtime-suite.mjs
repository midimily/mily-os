// Dedicated offline Linux container only. Each stage gets a new cgroup and /lab persists.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,appendFileSync,existsSync,lstatSync,readdirSync} from 'node:fs';
import {execFile,spawn} from 'node:child_process';
import {generateKeyPairSync} from 'node:crypto';
import {promisify} from 'node:util';
import {request} from 'node:https';
import {setTimeout as delay} from 'node:timers/promises';

const stage=process.argv[2];
if(process.argv.length!==3||!['install','initialize','serve'].includes(stage))throw Error('Usage: memory-runtime-suite.mjs install|initialize|serve');
const candidate='/lab/output/mily-os-platform',source='/lab/source',sdk='/lab/sdk/extracted/mily-platform-sdk';
const prefix='/lab/installed',sealed='/lab/memory-signed',node=sdk+'/runtime/bin/node';
const origin='https://127.0.0.1:18443',exec=promisify(execFile);
const report={kind:'platform-memory-stage',stage,passed:false,tests:[],samples:[],limitations:['Synthetic loopback data; not native VPS, systemd PID1 or long-term capacity']};
const json=p=>JSON.parse(readFileSync(p,'utf8'));
const write=(p,data)=>writeFileSync(p,typeof data==='string'?data:JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600});
const log=data=>appendFileSync('/lab/memory-'+stage+'.log',JSON.stringify({time:new Date().toISOString(),...data})+'\n',{mode:0o600});
const readNumber=p=>{try{const value=readFileSync(p,'utf8').trim();return /^\d+$/.test(value)?Number(value):null}catch{return null}};
function stderrClues(value){
 // Emit only fixed labels, allowlisted errno names and numeric memory thresholds.
 // Never copy a stderr line, shell argument, response body, hash or PEM text.
 const text=String(value??'');
 const patterns=[
  ['heap_exhausted',/out of memory|heap limit|ineffective mark-compacts|allocation failed/i],
  ['process_killed',/(?:^|\n)Killed(?:\s|$)/],
  ['memory_admission',/Memory admission|Insufficient host memory/i],
  ['cgroup_evidence',/cgroup.*(?:unavailable|missing|below|invalid)|memory\.max unavailable/i],
  ['signature_or_inventory',/signature|checksum mismatch|inventory mismatch|untrusted package/i],
  ['private_path_or_identity',/private.*required|owned by|non-root|required.*owner/i],
  ['destination_exists',/already exists|output exists|destination exists/i],
  ['missing_file',/ENOENT|no such file|cannot find module|module not found/i],
  ['access_denied',/EACCES|EPERM|permission denied/i],
  ['disk_exhausted',/ENOSPC|no space left|free disk/i],
  ['port_unavailable',/EADDRINUSE|configured port unavailable/i],
  ['tls_configuration',/TLS certificate|TLS key mismatch|certificate verify|PEM routines/i],
  ['initialization_failed',/account initialization failed|invalid enrollment|invalid internal account/i],
  ['service_readiness',/service startup timeout|service start failed|service exited before ready/i],
  ['timeout',/timeout|timed out|deadline/i]
 ];
 return{stderrBytes:Buffer.byteLength(text),clues:patterns.filter(([,pattern])=>pattern.test(text)).map(([label])=>label),
  errorCodes:[...new Set(text.match(/\b(?:EACCES|EPERM|ENOMEM|ENOSPC|ENOENT|EADDRINUSE|ECONNREFUSED|ETIMEDOUT|ERR_MODULE_NOT_FOUND)\b/g)??[])],
  memoryThresholds:[...text.matchAll(/\b(host total|host MemAvailable|cgroup limit|cgroup available estimate) below (\d{1,6}) MiB\b/g)].map(m=>({kind:m[1],minimumMiB:Number(m[2])})),rawStderrOmitted:true};
}
function cgroup(){
 let events=null;try{events=Object.fromEntries(readFileSync('/sys/fs/cgroup/memory.events','utf8').trim().split('\n').map(l=>{const [k,v]=l.split(' ');return[k,Number(v)]}))}catch{}
 return{currentBytes:readNumber('/sys/fs/cgroup/memory.current'),peakBytes:readNumber('/sys/fs/cgroup/memory.peak'),limitBytes:readNumber('/sys/fs/cgroup/memory.max'),swapBytes:readNumber('/sys/fs/cgroup/memory.swap.current'),events};
}
async function test(name,fn){
 const start=Date.now();log({event:'test_started',name});
 try{await fn();const result={name,status:'passed',durationMs:Date.now()-start};report.tests.push(result);log(result);console.log('PASS '+name)}
 catch(e){report.tests.push({name,status:'failed',durationMs:Date.now()-start,error:e.message});throw e}
}
async function command(file,args=[]){
 try{return(await exec(file,args,{cwd:'/lab',encoding:'utf8',timeout:180000,maxBuffer:1048576})).stdout}
 catch(e){
  const diagnostics=stderrClues(e.stderr);
  log({event:'command_failed',file,operation:args[0]??null,code:e.code??null,signal:e.signal??null,...diagnostics});
  throw Error('Command failed: '+file+' '+(args[0]??'')+'; code='+e.code+' signal='+e.signal+'; clues='+diagnostics.clues.join(','));
 }
}
const ctl=(...args)=>command(prefix+'/milyctl',args);
let service=null,cookie=null,ca=null,requestCount=0;
const children=new Set();
function api(path,body){
 requestCount++;
 return new Promise((yes,no)=>{
  const payload=body===undefined?null:JSON.stringify(body);
  const req=request(origin+path,{ca,method:payload?'POST':'GET',headers:{'sec-fetch-site':'same-origin','x-mily-request':'monitor',...(payload?{origin,'content-type':'application/json','content-length':Buffer.byteLength(payload)}:{}),...(cookie?{cookie:'__Host-mily_monitor='+cookie}:{})}},res=>{
   let data='';res.on('data',chunk=>{data+=chunk;if(data.length>1048576)req.destroy(Error('HTTP response too large'))});res.on('end',()=>yes({status:res.statusCode,headers:res.headers,body:data}));
  });
  req.setTimeout(15000,()=>req.destroy(Error('API timeout: '+path)));req.on('error',no);req.end(payload);
 });
}
function servicePids(){
 if(!service)return[];
 const found=new Set(),queue=[service.pid];
 while(queue.length){
  const pid=queue.shift();if(found.has(pid))continue;found.add(pid);
  try{for(const task of readdirSync('/proc/'+pid+'/task')){
   try{const text=readFileSync('/proc/'+pid+'/task/'+task+'/children','utf8').trim();if(text)queue.push(...text.split(/\s+/).map(Number))}catch{}
  }}catch{}
 }
 return[...found];
}
function sample(label){
 let rss=0,count=0;
 for(const pid of servicePids())try{const m=readFileSync('/proc/'+pid+'/status','utf8').match(/^VmRSS:\s+(\d+)\s+kB$/m);if(m){rss+=Number(m[1])*1024;count++}}catch{}
 const cg=cgroup(),value={label,at:new Date().toISOString(),serviceTreeRssBytes:rss,processCount:count,runnerRssBytes:process.memoryUsage().rss,cgroupCurrentBytes:cg.currentBytes};
 report.samples.push(value);log({event:'resource_sample',...value});return value;
}
async function start(){
 assert.equal(service,null,'Previous service must be stopped');
 const p=spawn(prefix+'/milyctl',['run'],{cwd:'/lab',detached:true,stdio:['ignore','pipe','pipe']});service=p;children.add(p);
 let pending='',stderrBytes=0,stderrTail='';
 p.stderr.on('data',chunk=>{stderrBytes+=chunk.length;stderrTail=(stderrTail+chunk.toString()).slice(-8192);log({event:'service_stderr',bytes:chunk.length,totalBytes:stderrBytes,...stderrClues(stderrTail)})});
 const ready=await new Promise((yes,no)=>{
  const timer=setTimeout(()=>finish(Error('Ready timeout; stderrBytes='+stderrBytes)),90000);
  const earlyExit=(code,signal)=>finish(Error('Service exited before ready: code='+code+' signal='+signal));
  const onError=e=>finish(Error('Service spawn failed: '+e.code));
  let settled=false;
  function finish(error,value){if(settled)return;settled=true;clearTimeout(timer);p.off('exit',earlyExit);p.off('error',onError);error?no(error):yes(value)}
  p.once('exit',earlyExit);p.once('error',onError);
  p.stdout.on('data',chunk=>{
   pending+=chunk.toString();if(pending.length>1048576){finish(Error('Service output exceeds budget'));pending='';return}
   while(pending.includes('\n')){const n=pending.indexOf('\n'),line=pending.slice(0,n);pending=pending.slice(n+1);
    let event;try{event=JSON.parse(line)}catch{continue}
    if(event.event==='ready'){
     const safe={event:'service_ready',buildId:event.buildId,identityAvailable:event.identityAvailable};log(safe);
     report.readyEvents??=[];report.readyEvents.push(safe);finish(null,event);
    }else if(event.event==='identity_unavailable'){log({event:'identity_unavailable'});report.identityLost=true}
   }
  });
 });
 assert.equal(ready.identityAvailable,true,'Identity must be ready, not degraded');
 assert.equal(ready.origin,origin);return ready;
}
async function stop(){
 if(!service)return;
 const p=service;
 assert.equal(p.exitCode,null,'Service exited unexpectedly');assert.equal(p.signalCode,null,'Service received unexpected signal');
 const descendants=servicePids();
 await new Promise((yes,no)=>{
  const timer=setTimeout(()=>{try{process.kill(-p.pid,'SIGKILL')}catch{}no(Error('Graceful stop timed out'))},20000);
  p.once('exit',(code,signal)=>{clearTimeout(timer);code===0&&signal===null?yes():no(Error('Unexpected stop result: code='+code+' signal='+signal))});p.kill('SIGTERM');
 });
 service=null;await delay(100);
 for(const pid of descendants)assert.equal(existsSync('/proc/'+pid),false,'Service descendant remained after stop');
}

try{
 process.umask(0o077);assert.equal(process.platform,'linux');assert.notEqual(process.getuid(),0);assert.equal(process.arch,'x64');
 process.chdir('/lab');report.startedAt=new Date().toISOString();report.cgroupStart=cgroup();
 report.environment={os:jsonFromOS(),node:process.version,uid:process.getuid(),network:'offline except controlled loopback',systemdPID1:readFileSync('/proc/1/comm','utf8').trim()==='systemd'};
 if(stage==='install'){
  assert.equal(existsSync(prefix),false);assert.equal(existsSync(sealed),false);
  await test('local-key-seals-real-source-built-candidate',async()=>{
   const pair=generateKeyPairSync('ed25519');write('/lab/memory-local-signing.pem',pair.privateKey.export({type:'pkcs8',format:'pem'}));
   const result=json(candidate+'/kit.json');assert.equal(result.role,'platform');assert.equal(result.trust,'local-build');report.releaseId=result.releaseId;
   await command(node,[source+'/deploy/source/seal.mjs',candidate,'/lab/memory-local-signing.pem',sealed]);
  });
  await test('signed-nonroot-install-and-uninitialized-diagnosis',async()=>{
   const result=JSON.parse((await command(sealed+'/install.sh',[prefix,sealed+'.public.pem'])).trim().split('\n').at(-1));assert.equal(result.installed,true);
   const d=JSON.parse(await ctl('diagnose'));assert.equal(d.initialized,false);assert.equal(d.liveHealth,'not_checked');
   assert.equal(lstatSync(prefix).mode&0o777,0o700);assert.equal(lstatSync(prefix+'/trusted-signing-public.pem').mode&0o777,0o400);
  });
 }else if(stage==='initialize'){
  await test('unchanged-password-derivation-and-private-enrollment',async()=>{
   // Real enrollment exits before init-platform starts. Keep its 64 MiB Argon2
   // WASM allocation out of the long-lived test controller as well.
   const passwordHash=(await command(node,['--input-type=module','-e',
    `import {hashPassword} from ${JSON.stringify(candidate+'/app/password.mjs')};process.stdout.write(Buffer.from(await hashPassword('operator','Synthetic-memory-test-only!')).toString('hex'));`
   ])).trim();assert.ok(/^[a-f0-9]{64}$/.test(passwordHash),'Invalid password digest');
   write('/lab/memory-enrollment.json',{accounts:[{username:'operator',passwordHash}],businesses:[{id:'synthetic',environment:'test',name:'Synthetic memory test'}],grants:[{subject:'operator',businessId:'synthetic',environment:'test'}]});
   assert.equal(lstatSync('/lab/memory-enrollment.json').mode&0o777,0o600);
  });
  await test('real-account-initialization-with-loopback-tls',async()=>{
   write('/lab/memory-tls.cnf','[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=127.0.0.1\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n');
   await command('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout','/lab/memory-tls-key.pem','-out','/lab/memory-tls-cert.pem','-days','1','-config','/lab/memory-tls.cnf']);
   write('/lab/memory-site.json',{origin,listenHost:'127.0.0.1',port:18443,kernelPort:13011});
   await ctl('init-platform','/lab/memory-site.json','/lab/memory-enrollment.json','/lab/memory-tls-key.pem','/lab/memory-tls-cert.pem');
   assert.equal(JSON.parse(await ctl('diagnose')).initialized,true);
  });
  await test('nonroot-unit-generation-without-systemd-install',async()=>{
   await ctl('unit','/lab/memory-generated.service');const unit=readFileSync('/lab/memory-generated.service','utf8');
   assert.ok(unit.includes('User='+process.getuid()+'\n'));assert.ok(unit.includes('KillMode=control-group'));assert.ok(unit.includes('WorkingDirectory='+prefix+'\n'));
   const policy=json(candidate+'/tools/resources.json'),budget=policy.phases?.runtime.serviceMemoryMaxMiB??policy.serviceMemoryMaxMiB;
   assert.ok(Number.isSafeInteger(budget)&&budget>0&&unit.includes('\nMemoryMax='+budget+'M\n'),'Unit must match the runtime resource policy');
   assert.equal(existsSync('/etc/systemd/system/mily-platform-test.service'),false);
  });
 }else{
  ca=readFileSync('/lab/memory-tls-cert.pem');
  await test('ready-identity-login-and-business-scope',async()=>{
   await start();sample('first-ready');
   const passwordHash=json('/lab/memory-enrollment.json').accounts[0].passwordHash;
   const result=await api('/monitor/api/login',{username:'operator',passwordHash});assert.equal(result.status,200,'Login status');
   assert.ok(Array.isArray(result.headers['set-cookie']),'Login must issue cookie');cookie=result.headers['set-cookie'][0].split(';')[0].split('=')[1];
   const session=await api('/monitor/api/session');assert.equal(session.status,200);assert.equal(JSON.parse(session.body).subject,'operator');
   assert.equal((await api('/monitor/api/businesses/synthetic/test/host')).status,200,'Own scope must be readable');
   assert.equal((await api('/monitor/api/businesses/other/test/host')).status,404,'Other scope must be refused');
   assert.equal((await api('/monitor/api/executeCode')).status,404);
  });
  await test('sixty-second-sampled-service-and-session-stability',async()=>{
   const startAt=Date.now();let samples=0;
   while(Date.now()-startAt<60000){
    assert.equal(service.exitCode,null);assert.equal(service.signalCode,null);assert.notEqual(report.identityLost,true,'Identity was lost');
    const value=sample('steady');assert.ok(value.processCount>0);assert.ok(value.cgroupCurrentBytes>0,'cgroup v2 memory.current is required');samples++;
    if(samples%5===0)assert.equal((await api('/monitor/api/session')).status,200);
    await delay(1000);
   }
   report.stabilityDurationMs=Date.now()-startAt;
  });
  await test('graceful-stop-reaps-service-descendants',stop);
  await test('same-instance-restart-preserves-existing-session-and-scope',async()=>{
   await start();sample('second-ready');const session=await api('/monitor/api/session');assert.equal(session.status,200);assert.equal(JSON.parse(session.body).subject,'operator');
   assert.equal((await api('/monitor/api/businesses/other/test/host')).status,404);assert.notEqual(report.identityLost,true);
   await stop();
  });
  report.httpRequests=requestCount;
 }
 report.passed=true;
}catch(e){report.error=String(e.message).slice(0,1500);log({event:'stage_failed',error:report.error});process.exitCode=1}
finally{
 if(service)try{await stop()}catch(e){report.cleanupError=e.message;report.passed=false;process.exitCode=1}
 for(const child of children)if(child.exitCode===null&&child.signalCode===null)try{process.kill(-child.pid,'SIGKILL')}catch{}
 report.cgroupEnd=cgroup();report.endedAt=new Date().toISOString();
 if(report.cgroupStart?.events&&report.cgroupEnd.events){
  report.oomKillDelta=report.cgroupEnd.events.oom_kill-report.cgroupStart.events.oom_kill;
  if(report.oomKillDelta>0){report.passed=false;process.exitCode=1}
 }
 writeFileSync('/lab/memory-'+stage+'.json',JSON.stringify(report,null,2)+'\n',{mode:0o600});
 console.log(JSON.stringify({stage,passed:report.passed,tests:report.tests.length,error:report.error??null,report:'/lab/memory-'+stage+'.json'}));
}
function jsonFromOS(){return Object.fromEntries(readFileSync('/etc/os-release','utf8').split('\n').filter(l=>/^[A-Z_]+=/.test(l)).map(l=>{const n=l.indexOf('=');return[l.slice(0,n),l.slice(n+1).replace(/^"|"$/g,'')]}))}
