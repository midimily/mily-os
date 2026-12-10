import assert from 'node:assert/strict';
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
  assert.ok(outputs(result).some(value=>value.includes('P0_SUM 16')));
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
 await ctx.test('codemode-unbounded-code-is-contained-by-runtime-limit-or-explicit-process-watchdog',async()=>{
  await plan([call('cpu',code('while(true) {}')),{text:'CPU execution refused.'}]);
  let timedOut=false;
  const execution=(async()=>{const id=await workspace.newChat('P0 bounded resource probe',MODEL);await workspace.waitForAgent(id);return (await workspace.getChatHistory(id)).messages})().catch(error=>{if(timedOut)return null;throw error});
  const started=Date.now();
  try {
    const messages=await bounded(execution,3000);
    const output=outputs({history:messages}).join('\n');assert.match(output,/CPU|time limit|exceeded/i);
    ctx.report.resourceLimit={requestedCpuMs:50,nativeCpuRefusal:true,processWatchdog:false,memoryLimitVerified:false};
  } catch(error) {
    if(error.message!=='P0_DEADLINE')throw error;
    timedOut=true;await monitor();await ctx.stopWorkshop();await execution;
    ctx.report.resourceLimit={requestedCpuMs:50,nativeCpuRefusal:false,processWatchdog:true,wallMs:Date.now()-started,memoryLimitVerified:false};
  }
  await monitor();
 });
}, {kind:'readonly-codemode-integration',codemode:true});
