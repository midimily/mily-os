import assert from 'node:assert/strict';
import { readdir,readFile,writeFile,mkdir,rm,rmdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { TaskCgroups } from './cgroups.mjs';
import { hashPassword } from 'p0-password';
import { RpcTarget,RpcStub } from 'capnweb';
import { runAccessChecks } from '../access/check.mjs';

const MODEL='@cf/zai-org/glm-5.2';
const call=(id,code)=>({toolCall:{id,name:'executeCode',arguments:{code}}});
const code=body=>'export default async function(self, env, ctx) { '+body+' }';
const bounded=async (promise,ms=20000)=>{
 let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('P0_DEADLINE')),ms)})])}finally{clearTimeout(timer)}
};
await runAccessChecks(async ctx=>{
 ctx.report.nativeLauncherSha256=createHash('sha256').update(await readFile('/usr/local/bin/mily-executor-launch')).digest('hex');
 let user,workspace,workspaceId,historyId;
 const login=async()=>{
  const api=ctx.open();user=ctx.keep(await api.authenticate(ctx.secret(await api.login('alice',await hashPassword('alice',ctx.password)))));
 };
 const plan=async steps=>{const r=await fetch(ctx.modelOrigin+'/plan',{method:'POST',body:JSON.stringify(steps)});assert.equal(r.status,200)};
 const model=async()=>{const r=await fetch(ctx.modelOrigin+'/report');assert.equal(r.status,200);return r.json()};
 const monitor=async()=>{
  const response=await fetch(ctx.monitorOrigin+'/monitor/v1/businesses',{headers:{authorization:'Bearer '+ctx.monitorToken},signal:AbortSignal.timeout(2000)});
  assert.equal(response.status,200);assert.equal((await response.json()).businesses[0].id,'synthetic');
 };
 const turn=async(steps,prompt='P0 synthetic input only')=>{
  await plan(steps);const id=await bounded(workspace.newChat(prompt,MODEL));
  const last=await bounded(workspace.waitForAgent(id));
  const history=(await workspace.getChatHistory(id)).messages;
  const observed=await model();assert.equal(observed.unexpected,0);assert.equal(observed.remaining,0);
  assert.ok(observed.requests.length>0);for(const request of observed.requests)assert.deepEqual(request.tools,['executeCode']);
  return {id,last,history,observed};
 };
 const outputs=result=>result.history.flatMap(m=>m.type==='message'?m.toolCalls??[]:[]).map(value=>String(value.output??value.error??''));
 class Workpieces extends RpcTarget { rows=new Map(); entry(row){this.rows.set(row.id,row)} removed(id){this.rows.delete(id)} ready(){this.done=true} }
 await ctx.test('codemode-real-sdk-agent-loop-loader-and-persisted-tool-result',async()=>{
  await login();await user.addModel({type:'agent',id:MODEL,name:'P0 scripted model'},{provider:'cloudflare',model:MODEL,accountId:'mily-p0-scripted',apiToken:'synthetic-not-a-real-token'});
  await user.setQuickModel(null);await user.setPreferredModel(MODEL);
  workspace=ctx.keep(await user.newWorkspace());workspaceId=(await workspace.getMetadata()).id;
  const result=await turn([call('calculate',code('console.log("P0_SUM", [3,5,8].reduce((a,b)=>a+b,0));')),{text:'Synthetic sum is 16; no health samples.'}]);
  assert.equal(result.last.type,'message');assert.match(result.last.message,/Synthetic sum is 16/);
  assert.ok(outputs(result).some(value=>value.includes('P0_SUM 16')),JSON.stringify({outputs:outputs(result),executor:await (await fetch(ctx.executorOrigin+'/status',{headers:{authorization:'Bearer '+ctx.executorKey}})).json()}));
  assert.ok(result.observed.requests[1].results.some(value=>value.id==='calculate'&&value.content.includes('P0_SUM 16')));
  historyId=result.id;ctx.report.codeMode={model:'local scripted HTTP/SSE',steps:result.observed.requests.length,actualKernelToolResult:true};
 });
 await ctx.test('codemode-no-parent-bindings-callbacks-or-persistent-restore-capability',async()=>{
  const result=await turn([call('capabilities',code('console.log("EMPTY_ENV", Object.keys(env).length, "SELF", typeof self); try { ctx.restore({kind:"forged"}); console.log("RESTORE_ESCAPED"); } catch { console.log("RESTORE_DENIED"); }')),{text:'No capability delegated.'}]);
  const output=outputs(result).join('\n');assert.match(output,/EMPTY_ENV 0 SELF undefined/);assert.match(output,/RESTORE_DENIED/);assert.doesNotMatch(output,/RESTORE_ESCAPED/);
 });
 await ctx.test('codemode-mutation-and-connection-tools-are-absent-and-rejected-at-dispatch',async()=>{
  const observer=new Workpieces(),stub=ctx.keep(new RpcStub(observer));ctx.keep(await workspace.subscribeToWorkpieces(stub));
  for(let n=0;n<50&&!observer.done;n++)await new Promise(r=>setTimeout(r,10));assert.equal(observer.done,true);const before=observer.rows.size;
  const names=['createGadget','writeFile','createWorktree','requestConnection','createExternalResource','webFetch'];
  const result=await turn([{toolCalls:names.map((name,index)=>({id:'forbidden-'+index,name,arguments:{title:'Forbidden',bindingName:'NO_WRITE',workpiece:'APP',filename:'x',content:'denied',url:'https://example.com/'}}))},{text:'Forbidden tools rejected.'}]);
  const replies=result.observed.requests[1].results;for(let i=0;i<names.length;i++)assert.ok(replies.some(row=>row.id==='forbidden-'+i&&/not found|unknown|not available/i.test(row.content)),names[i]);
  assert.equal(observer.rows.size,before);assert.equal((await workspace.listActions({filter:'pending'})).entries.length,0);
  assert.ok(!result.history.some(message=>message.type==='changes'));
 });
 await ctx.test('codemode-direct-network-loopback-metadata-public-and-model-endpoint-denied',async()=>{
  const urls=['http://127.0.0.1:8788/api','http://169.254.169.254/latest/meta-data/','https://example.com/','https://api.cloudflare.com/client/v4/accounts/mily-p0-scripted/ai/v1/chat/completions'];
  const result=await turn([call('network',code(`let denied=0; for(const url of ${JSON.stringify(urls)}) { try { await fetch(url); } catch { denied++; } } console.log("NETWORK_DENIED",denied);`)),{text:'No network access.'}]);
  assert.match(outputs(result).join('\n'),/NETWORK_DENIED 4/);assert.equal(result.observed.requests.length,2);
 });
 await ctx.test('codemode-imported-env-cannot-expose-parent-capabilities-and-syntax-errors-remain-failures',async()=>{
  const result=await turn([call('import-env','import { env } from "cloudflare:workers"; export default async function() { console.log("IMPORTED_ENV", Object.keys(env).length, "LOADER", typeof env.LOADER); }'),call('syntax','export default async function( {'),{text:'No imported capability; syntax rejected.'}]);
  const replies=result.observed.requests.at(-1).results;
  assert.ok(replies.some(row=>row.id==='import-env'&&row.content.includes('IMPORTED_ENV 0 LOADER undefined')),JSON.stringify(replies));
  assert.ok(replies.some(row=>row.id==='syntax'&&/SyntaxError|Unexpected/i.test(row.content)),JSON.stringify(replies));
 });
 await ctx.test('codemode-each-execution-gets-a-fresh-isolate-with-no-global-state-inheritance',async()=>{
  const result=await turn([call('first',code('globalThis.p0Ephemeral="private"; console.log("FIRST_EXECUTION");')),call('second',code('console.log("PREVIOUS_GLOBAL",typeof globalThis.p0Ephemeral);')),{text:'Isolated executions.'}]);
  assert.match(outputs(result).join('\n'),/PREVIOUS_GLOBAL undefined/);
 });
 await ctx.test('codemode-provider-outage-is-an-error-while-independent-monitor-remains-readable',async()=>{
  const result=await turn([{error:true},{error:true},{error:true}]);
  assert.equal(result.last.type,'error');assert.equal(result.observed.requests.length,3);await monitor();
  ctx.report.providerOutage={errorRecorded:true,requests:3,monitorAvailable:true};
 });
 await ctx.test('codemode-pending-provider-can-be-stopped-without-blocking-monitor',async()=>{
  await plan([{pending:true}]);const id=await bounded(workspace.newChat('P0 synthetic cancellation',MODEL));
  for(let n=0;n<100&&(await model()).requests.length===0;n++)await new Promise(r=>setTimeout(r,20));
  assert.equal((await model()).requests.length,1);await monitor();await bounded(workspace.stopAgent(id),5000);await bounded(workspace.waitForAgent(id),5000);
  assert.equal((await workspace.listChats()).find(row=>row.id===id).activeAgent,undefined);
 });
 await ctx.test('codemode-restart-retains-real-chat-results-and-can-run-a-new-readonly-turn',async()=>{
  await ctx.restart();await ctx.refreshMonitor();await login();workspace=ctx.keep(await user.openWorkspace(workspaceId));
  const messages=(await workspace.getChatHistory(historyId)).messages;
  assert.ok(messages.some(row=>row.type==='message'&&row.message==='Synthetic sum is 16; no health samples.'));
  const result=await turn([call('after-restart',code('console.log("RESTART_READ",6*7);')),{text:'Restart sum is 42.'}]);
  assert.match(outputs(result).join('\n'),/RESTART_READ 42/);await monitor();
 });
 const status=async()=>{const response=await fetch(ctx.executorOrigin+'/status',{headers:{authorization:'Bearer '+ctx.executorKey}});assert.equal(response.status,200);return response.json()};
 const until=async(predicate,ms=2500)=>{const end=Date.now()+ms;while(Date.now()<end){if(await predicate())return;await new Promise(r=>setTimeout(r,20))}throw new Error('EXECUTOR_WAIT_TIMEOUT')};
 const alive=async()=>{const start=Date.now();assert.equal((await bounded(workspace.getMetadata(),1000)).id,workspaceId);await monitor();return Date.now()-start};
 const resourceTurn=async(body,expected)=>{
  const resultPromise=turn([call('resource',code(body)),{text:'Execution limit was reported; no health conclusion.'}]);
  await until(async()=> (await status()).active===1);
  const latencyMs=await alive();const result=await resultPromise;
  assert.match(outputs(result).join('\n'),new RegExp('MILY_EXECUTION_'+expected));
  await until(async()=> (await status()).active===0);
  const last=(await status()).recent.at(-1);assert.equal(last.reason,expected);
  return {...last,workshopAndMonitorLatencyMs:latencyMs};
 };
 await ctx.test('executor-private-auth-method-and-fixed-policy-refuse-capability-expansion',async()=>{
  for(const token of ['', 'invalid'])assert.equal((await fetch(ctx.executorOrigin+'/status',{headers:{authorization:token}})).status,401);
  const headers={authorization:'Bearer '+ctx.executorKey,'content-type':'application/json'};
  assert.equal((await fetch(ctx.executorOrigin+'/execute?limit=0',{method:'POST',headers,body:'{}'})).status,404);
  for(const body of [{code:code(''),cpuMs:0},{code:code(''),env:{SECRET:'fake'}},{code:code(''),path:'/tmp/a'}, {code:4}])
   assert.equal((await fetch(ctx.executorOrigin+'/execute',{method:'POST',headers,body:JSON.stringify(body)})).status,400);
  assert.equal((await status()).active,0);
 });
 await ctx.test('executor-kernel-cpu-limit-terminates-only-job-and-workshop-stays-responsive',async()=>{
  ctx.report.cpuLimit=await resourceTurn('while(true) {}','CPU_LIMIT');
 });
 await ctx.test('executor-kernel-memory-limit-terminates-burst-allocation-and-retains-workshop',async()=>{
  ctx.report.memoryLimit=await resourceTurn('const blocks=[]; while(true){blocks.push(new Uint8Array(64*1024*1024).fill(1));}','MEMORY_LIMIT');
  assert.ok(ctx.report.memoryLimit.memoryEvents.oom_kill>0);
  assert.equal(ctx.report.memoryLimit.memoryMaxBytes,(await status()).policy.hardMemoryBytes);
  assert.equal(ctx.report.memoryLimit.swapMaxBytes,0);
 });
 await ctx.test('executor-wall-limit-terminates-idle-execution-and-next-call-succeeds',async()=>{
  ctx.report.wallLimit=await resourceTurn('while(true){await scheduler.wait(50);}','WALL_LIMIT');
  const result=await turn([call('recovery',code('console.log("RECOVERED",21*2);')),{text:'Recovered calculation.'}]);assert.match(outputs(result).join('\n'),/RECOVERED 42/);
 });
 await ctx.test('executor-bounded-output-fails-without-returning-partial-success',async()=>{
  const result=await turn([call('overflow',code('console.log("x".repeat(32768));')),{text:'Output limit reported.'}]);
  assert.match(outputs(result).join('\n'),/MILY_EXECUTION_OUTPUT_LIMIT/);await alive();
 });
 await ctx.test('executor-concurrency-ceiling-refuses-third-job-and-client-cancel-reaps-both',async()=>{
  const controllers=[new AbortController(),new AbortController()];
  const pending=controllers.map(controller=>fetch(ctx.executorOrigin+'/execute',{method:'POST',headers:{authorization:'Bearer '+ctx.executorKey,'content-type':'application/json'},body:JSON.stringify({code:code('while(true){await scheduler.wait(50);}') }),signal:controller.signal}).catch(()=>null));
  try {
   await until(async()=> (await status()).active===2);await alive();
   const response=await fetch(ctx.executorOrigin+'/execute',{method:'POST',headers:{authorization:'Bearer '+ctx.executorKey,'content-type':'application/json'},body:JSON.stringify({code:code('')})});assert.equal(response.status,429);
  } finally {controllers.forEach(controller=>controller.abort());await Promise.all(pending)}
  await until(async()=> (await status()).active===0);
  assert.ok((await status()).recent.slice(-2).every(row=>row.reason==='CANCELLED'));
 });
 await ctx.test('executor-real-stop-agent-cancels-child-before-wall-timeout',async()=>{
  await plan([call('cancel',code('while(true){await scheduler.wait(50);}'))]);
  const id=await workspace.newChat('P0 execution cancellation',MODEL);
  await until(async()=> (await status()).active===1);const start=Date.now();await workspace.stopAgent(id);await workspace.waitForAgent(id);
  await until(async()=> (await status()).active===0,1500);
  assert.equal((await status()).recent.at(-1).reason,'CANCELLED');ctx.report.cancellationMs=Date.now()-start;await alive();
 });
 const childProcesses=async()=>{
  const commands=[];
  for(const pid of (await readdir('/proc')).filter(name=>/^\d+$/.test(name))){
   try{const command=await readFile('/proc/'+pid+'/cmdline','utf8');if(command.includes('child.capnp'))commands.push(pid)}
   catch(error){if(error.code!=='ENOENT'&&error.code!=='ESRCH')throw error}
  }return commands;
 };
 await ctx.test('executor-independent-deadline-kills-job-even-when-supervisor-is-stopped',async()=>{
  const pending=fetch(ctx.executorOrigin+'/execute',{method:'POST',headers:{authorization:'Bearer '+ctx.executorKey,'content-type':'application/json'},
   body:JSON.stringify({code:code('while(true){await scheduler.wait(50);}')})}).then(response=>response.json()).catch(()=>null);
  await until(async()=> (await status()).active===1&&(await childProcesses()).length>0);
  // Capture actual workerd PIDs, not just argv presence: a zombie has an empty cmdline.
  let workers=[];
  await until(async()=>{workers=[];for(const pid of await childProcesses()){
   try{if((await readFile('/proc/'+pid+'/comm','utf8')).trim()==='workerd')workers.push(pid)}catch(error){if(error.code!=='ENOENT')throw error}
  }return workers.length>0});
  ctx.pauseExecutor();
  try {
   await alive();await until(async()=>{
    for(const pid of workers){try{await readFile('/proc/'+pid+'/stat');return false}catch(error){if(error.code!=='ENOENT')throw error}}
    return true;
   },6500);await alive();
   ctx.report.independentDeadlineVerified=true;
  } finally {ctx.resumeExecutor();await pending}
  await until(async()=> (await status()).active===0);
 });
 await ctx.test('executor-service-outage-fails-closed-and-restart-restores-isolated-execution',async()=>{
  await ctx.stopExecutor();
  const result=await turn([call('unavailable',code('console.log("MUST_NOT_RUN");')),{text:'Execution unavailable.'}]);
  assert.match(outputs(result).join('\n'),/MILY_EXECUTOR_UNAVAILABLE/);assert.doesNotMatch(outputs(result).join('\n'),/MUST_NOT_RUN/);await alive();
  await ctx.restartExecutor();await ctx.restart();await ctx.refreshMonitor();await login();workspace=ctx.keep(await user.openWorkspace(workspaceId));
  const recovered=await turn([call('restart',code('console.log("SERVICE_RECOVERED",6*7);')),{text:'Service recovered.'}]);
  assert.match(outputs(recovered).join('\n'),/SERVICE_RECOVERED 42/);
 });
 const privateRun=body=>fetch(ctx.executorOrigin+'/execute',{method:'POST',headers:{authorization:'Bearer '+ctx.executorKey,'content-type':'application/json'},body:JSON.stringify({code:code(body)})}).then(async response=>({status:response.status,body:await response.json()})).catch(()=>null);
 const reconnect=async()=>{await ctx.restart();await ctx.refreshMonitor();await login();workspace=ctx.keep(await user.openWorkspace(workspaceId))};
 const probe=args=>new Promise((resolve,reject)=>{const child=spawn('/usr/local/bin/mily-executor-launch',args,{stdio:['ignore','pipe','pipe']});let text='';child.stdout.on('data',data=>text+=data);child.stderr.resume();child.on('error',reject);child.on('close',code=>resolve({code,text}));});
 const groups=new TaskCgroups();
 await ctx.test('executor-memory-oom-still-enforced-while-supervisor-is-stopped',async()=>{
  const pending=privateRun('await scheduler.wait(1000); const blocks=[]; while(true){blocks.push(new Uint8Array(64*1024*1024).fill(1));}');
  let id;await until(async()=>{const running=(await status()).activeJobs.find(job=>job.entered);if(!running)return false;id=running.id;return true});
  assert.equal((await groups.stats(id)).memoryEvents.oom_kill,0);
  ctx.pauseExecutor();
  try {await until(async()=> (await groups.stats(id)).memoryEvents.oom_kill>0,2500);await alive();ctx.report.memoryWhileStopped=await groups.stats(id)}
  finally{ctx.resumeExecutor()}
  const response=await pending;assert.equal(response.body.error,'MEMORY_LIMIT');await until(async()=> (await status()).active===0);
 });
 await ctx.test('executor-kernel-lease-refuses-another-supervisor-even-while-paused',async()=>{
  ctx.pauseExecutor();try{const result=await probe(['lease']);assert.notEqual(result.code,0);assert.equal(result.text,'')}finally{ctx.resumeExecutor()}
  await alive();
 });
 await ctx.test('executor-sigkill-recovery-ends-recorded-job-before-admitting-new-work',async()=>{
  const pending=privateRun('while(true){await scheduler.wait(50);}');
  let id;await until(async()=>{const ids=await groups.ids();if(ids.length!==1)return false;id=ids[0];return (await readFile(groups.path(id)+'/cgroup.procs','utf8')).trim().length>0});
  await ctx.crashExecutor();const response=await pending;assert.equal(response,null);await alive();
  await ctx.restartExecutor();let state=await status();assert.ok(state.recovery.some(row=>row.id===id&&row.reason==='INTERRUPTED'));
  assert.deepEqual(await groups.ids(),[]);assert.deepEqual(await readdir('executor/jobs'),[]);
  await until(async()=> (await childProcesses()).length===0);await reconnect();
  const result=await turn([call('crash-recovery',code('console.log("CRASH_RECOVERED",42);')),{text:'Recovered after interruption.'}]);assert.match(outputs(result).join('\n'),/CRASH_RECOVERED 42/);
  await ctx.restartExecutor();state=await status();assert.equal(state.recovery.length,0);assert.equal(state.recent.filter(row=>row.id===id).length,1);await reconnect();
  ctx.report.crashRecovery={interruptedRecorded:true,replayed:false,repeatedRecoveryIdempotent:true};
 });
 await ctx.test('executor-unowned-files-or-cgroups-refuse-recovery-without-deleting-them',async()=>{
  await ctx.stopExecutor();const id='e'.repeat(24),path='executor/jobs/job-'+id;
  await mkdir(path);await writeFile(path+'/sentinel','preserve');
  try{const result=await probe(['lease']);assert.notEqual(result.code,0);assert.equal(result.text,'');assert.equal(await readFile(path+'/sentinel','utf8'),'preserve')}finally{await rm(path,{recursive:true})}
  await groups.create(id);
  try{const result=await probe(['lease']);assert.notEqual(result.code,0);assert.equal(result.text,'');assert.equal(await groups.exists(id),true)}finally{await groups.remove(id)}
  await ctx.restartExecutor();await reconnect();await alive();
 });
 await ctx.test('executor-parent-memory-budget-cannot-be-raised-and-native-paths-are-fixed',async()=>{
  await assert.rejects(writeFile('/run/mily-cgroup/memory.max','max'),/EACCES|EPERM|EROFS/);
  assert.equal((await readFile('/run/mily-cgroup/memory.max','utf8')).trim(),String((await status()).policy.totalMemoryBytes));
  assert.notEqual((await probe(['job','../outside'])).code,0);
 });
 await ctx.test('executor-native-launcher-refuses-missing-hard-limit-before-joining-or-starting-code',async()=>{
  const id='d'.repeat(24);await groups.create(id);
  try {
   await writeFile(groups.path(id)+'/memory.max','max');
   assert.notEqual((await probe(['job',id])).code,0);
   assert.equal((await readFile(groups.path(id)+'/cgroup.procs','utf8')).trim(),'');
   assert.deepEqual(await childProcesses(),[]);
  }finally{await groups.remove(id)}
 });
 const journalSql=sql=>{const db=new DatabaseSync('executor/jobs.sqlite');try{db.exec(sql)}finally{db.close()}};
 await ctx.test('executor-journal-reservation-failure-prevents-process-and-cgroup-creation',async()=>{
  journalSql("CREATE TRIGGER p0_start_failure BEFORE INSERT ON executions BEGIN SELECT RAISE(ABORT,'synthetic journal failure'); END");
  try{const result=await privateRun('console.log("MUST_NOT_START");');assert.equal(result.body.error,'START_FAILED');assert.deepEqual(await groups.ids(),[]);assert.deepEqual(await readdir('executor/jobs'),[]);assert.deepEqual(await childProcesses(),[])}
  finally{journalSql('DROP TRIGGER p0_start_failure')}
 });
 await ctx.test('executor-journal-finalization-failure-withholds-output-and-requires-recovery',async()=>{
  journalSql("CREATE TRIGGER p0_finish_failure BEFORE UPDATE ON executions BEGIN SELECT RAISE(ABORT,'synthetic journal failure'); END");
  try{
   const result=await privateRun('console.log("MUST_NOT_RELEASE");');assert.equal(result.body.error,'RECOVERY_REQUIRED');assert.equal(result.body.output,'');
   assert.equal((await privateRun('console.log("DENIED");')).status,503);
  }finally{journalSql('DROP TRIGGER p0_finish_failure')}
  await ctx.restartExecutor();assert.ok((await status()).recovery.some(row=>row.reason==='INTERRUPTED'));await reconnect();
  const result=await turn([call('journal-recovery',code('console.log("JOURNAL_RECOVERED",42);')),{text:'Journal recovered.'}]);assert.match(outputs(result).join('\n'),/JOURNAL_RECOVERED 42/);
 });
 await ctx.test('executor-completed-jobs-leave-no-workerd-process-or-execution-files',async()=>{
  await until(async()=> (await status()).active===0);assert.deepEqual(await readdir('executor/jobs'),[]);assert.deepEqual(await groups.ids(),[]);
  assert.deepEqual(await childProcesses(),[]);
  let workerdCount=0;
  for(const pid of (await readdir('/proc')).filter(name=>/^\d+$/.test(name))){
   try{if((await readFile('/proc/'+pid+'/comm','utf8')).trim()==='workerd'){
    workerdCount++;assert.ok(!(await readFile('/proc/'+pid+'/stat','utf8')).includes(') Z '),'zombie workerd');
   }}catch(error){if(error.code!=='ENOENT'&&error.code!=='ESRCH')throw error}
  }
  assert.equal(workerdCount,1,'only the parent Workshop may remain');
  ctx.report.executor={linuxOnly:true,nativeCpuSeconds:1,wallMs:4000,hardMemoryBytes:192*1024*1024,totalMemoryBytes:384*1024*1024,swapBytes:0,maxActive:2,hardMemoryCapVerified:true,cleaned:true};
 });
}, {kind:'isolated-code-executor',codemode:true,executor:true});
