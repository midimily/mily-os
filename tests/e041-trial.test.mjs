import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {mkdtempSync,realpathSync,readFileSync,writeFileSync,rmSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {CostLedger,USD} from '../p0/analysis/cost.mjs';
import {readOperatorBudget} from '../p0/analysis/platform.mjs';
import {prepareTrial,reviewTrial,runTrial,trialReceipt} from '../p0/analysis/trial.mjs';
import {root} from '../scripts/lib/foundation.mjs';

const base=Date.UTC(2026,11,19,5);
const rates={model:'fixture-2026-01-01',inputRate:500,outputRate:1000,dailyLimitNanoUsd:USD};
const fake='sk-'+'synthetic'.repeat(4);
function fixture(t,terms=rates) {
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'trial-test-')));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let at=base;
  const clock=()=>at;
  const file=join(dir,'cost.sqlite');
  new CostLedger(file,{clock}).close();
  const prepare=()=>prepareTrial(dir,terms,at);
  const plan=prepare(),id=plan.trialId;
  const path=join(dir,'trial-'+id+'.json');
  const receipt=()=>trialReceipt(dir,id);
  const run=(transport,overrides={})=>runTrial(dir,id,plan.digest,{clock,readKey:()=>fake,transport,...overrides});
  return {dir,path,file,prepare,clock,id,plan,run,receipt,
    update(fn){const value=JSON.parse(readFileSync(path));fn(value);writeFileSync(path,JSON.stringify(value));},
    time(now){at=now;}};
}
function reply(request,edit=()=>{}) {
  const body=JSON.parse(request.body);
  const priority=JSON.parse(body.input).map(i=>i.ref);
  const result={model:body.model,status:'completed',usage:{input_tokens:1024,output_tokens:90,total_tokens:1114},
    output:[{type:'message',status:'completed',role:'assistant',content:[{type:'output_text',text:JSON.stringify({priority})}]}]};
  edit(result);
  return Response.json(result);
}

test('E041 first-use policy refuses excess costs, unversioned models, expired approvals and traversal before reading key',async t=>{
  const c=fixture(t);
  for(const patch of [{dailyLimitNanoUsd:USD+1},{dailyLimitNanoUsd:100},{dailyLimitNanoUsd:null},
    {model:'unversioned'},{inputRate:0},{inputRate:1.3}])
    assert.throws(()=>prepareTrial(c.dir,{...rates,...patch},base));
  assert.throws(()=>reviewTrial(c.dir,'../outside',base));
  let reads=0;
  const never={clock:c.clock,readKey:()=>{reads++;return fake;},transport:()=>assert.fail()};
  await assert.rejects(runTrial(c.dir,c.id,'a'.repeat(64),never));
  c.time(base-1);
  await assert.rejects(c.run(never.transport,never));
  c.time(c.plan.validUntil);
  await assert.rejects(c.run(never.transport,never));
  c.time(base);
  c.update(p=>p.policy.scopes[0].environment='production');
  await assert.rejects(c.run(never.transport,never));
  assert.equal(reads,0);
  assert.equal(c.receipt().state,'not_reserved');
  const midnight=Date.UTC(2026,11,20);
  assert.equal(prepareTrial(c.dir,rates,midnight-5000).validUntil,midnight);
});

test('E041 concurrent trials share one reservation. Only codes and refs reach the adapter, no keys reach disk',async t=>{
  const c=fixture(t);
  const alternate=c.prepare();
  let calls=0;
  const result=await c.run(async(url,request)=>{
    calls++;
    assert.equal(url,'https://api.openai.com/v1/responses');
    assert.equal(request.headers.authorization,'Bearer '+fake);
    assert.equal(request.redirect,'error');
    assert.doesNotMatch(request.body,/mily-platform|synthetic-probe|sk-|trialId|evidenceId/);
    assert.equal(c.receipt().state,'held');
    await assert.rejects(runTrial(c.dir,alternate.trialId,alternate.digest,{clock:c.clock,
      readKey:()=>fake,transport:()=>{calls++;}}));
    return reply(request);
  });
  assert.equal(result.status,'ranked');
  assert.equal(calls,1);
  assert.equal(c.receipt().state,'settled');
  assert.equal(c.receipt().inputTokens,1024);
  assert.equal(c.receipt().amountNanoUsd,602000);
  assert.throws(c.prepare);
  for(const name of readdirSync(c.dir)) assert.equal(readFileSync(join(c.dir,name)).includes(fake),false);
  assert.equal(JSON.stringify(result).includes(fake),false);
});

test('E041 R2 one-cent policy uses the standard tier, reserves the ceiling and matches the metered cost',async t=>{
  const c=fixture(t,{model:'gpt-5.4-mini-2026-03-17',inputRate:750,outputRate:4500,dailyLimitNanoUsd:10000000});
  assert.equal(c.plan.budget.maxReservationNanoUsd,7296000);
  const result=await c.run((url,r)=>{
    const body=JSON.parse(r.body);
    assert.equal(body.service_tier,'default');
    assert.equal(body.max_output_tokens,256);
    assert.equal(body.store,false);
    assert.deepEqual(body.tools,[]);
    return reply(r,v=>{v.service_tier='default';});
  });
  assert.equal(result.httpStatus,200);
  assert.equal(result.status,'ranked');
  assert.equal(result.receipt.amountNanoUsd,1024*750+90*4500);
  assert.throws(c.prepare);
});

test('E041 R2 provider failure exposes only HTTP status and freezes unverified charges',async t=>{
  for(const [status,transport] of [
    [200,(_,r)=>reply(r,v=>{v.service_tier='priority';})],
    [401,()=>new Response(fake,{status:401})],
    [null,()=>{throw Error(fake);}]
  ]){
    const c=fixture(t);
    const result=await c.run(transport);
    assert.equal(result.httpStatus,status);
    assert.equal(result.status,'local_only');
    assert.equal(result.receipt.state,'held');
    assert.equal(result.dispatched,true);
    assert.equal(JSON.stringify(result).includes(fake),false);
    assert.throws(c.prepare);
  }
});

test('E041 R2 Mac launcher rejects untrusted targets and prevents unintended sends',()=>{
  execFileSync('python3',['-I','-B',join(root,'scripts/release/e041/test_field.py')],{stdio:'pipe'});
});

test('E041 unverified transport and impossible usage hold maximum across restarts and UTC rollover',async t=>{
  for(const transport of [
    ()=>{throw Error('deadline');},
    ()=>new Response('bad',{status:429}),
    (_,r)=>reply(r,v=>{v.usage.total_tokens++;}),
    (_,r)=>reply(r,v=>{v.usage={input_tokens:9000,output_tokens:1,total_tokens:9001};}),
    (_,r)=>reply(r,v=>{v.model='other-2025-12-01';})
  ]){
    const c=fixture(t);
    const result=await c.run(transport);
    assert.equal(result.status,'local_only');
    assert.equal(result.receipt.state,'held');
    assert.equal(result.receipt.amountNanoUsd,c.plan.budget.maxReservationNanoUsd);
    c.time(Date.UTC(2027,0,3));
    assert.equal(readOperatorBudget(c.dir,c.clock()).pending,true);
    assert.throws(c.prepare);
  }
});

test('E041 revoked in flight or invalid answer with valid usage settles but never presents advice',async t=>{
  for(const revoke of [true,false]){
    const c=fixture(t);
    const result=await c.run((_,request)=>{
      if(revoke) rmSync(c.path);
      return reply(request,res=>{if(!revoke) res.output[0].content[0].text='{"priority":["untrusted"]}';});
    });
    assert.equal(result.status,'local_only');
    assert.equal(result.reason,revoke?'changed_after_call':'invalid_reply');
    assert.equal(result.receipt.state,'settled');
    assert.ok(!('priority' in result));
  }
});

test('E041 shared monthly ledger blocks a request even when the next day has a fresh call allowance',async t=>{
  const c=fixture(t);
  const yesterday=base-86400000;
  const ledger=new CostLedger(c.file,{clock:c.clock});
  try {
    const budget=ledger.budget('other',{model:rates.model,inputRate:1200000,outputRate:662500,
      inputCeiling:8192,dailyCalls:1,validUntil:base});
    const id='1'.repeat(64);
    budget.reserve(id,yesterday);
    budget.settle(id,{input:8192,output:256});
  } finally {ledger.close();}
  assert.equal(readOperatorBudget(c.dir,base).remainingNanoUsd,0);
  assert.throws(c.prepare);
  let reads=0,requests=0;
  await assert.rejects(c.run(()=>{requests++;},{readKey:()=>{reads++;return fake;}}));
  assert.equal(reads,0);
  assert.equal(requests,0);
});

test('E041 standalone pack self-test has no paid request',()=>{
  const result=JSON.parse(execFileSync(process.execPath,[join(root,'deploy/e041/offline.mjs')],{stdio:'pipe'}));
  assert.deepEqual(result,{mode:'offline',mockCalls:1,replay:'blocked',externalRequests:0,chargedUsd:0});
});

test('E041 the 5-second transport deadline aborts in flight, preserves the hold and forbids retry',async t=>{
  const c=fixture(t);
  let calls=0,aborted=false;
  const hang=(_url,opts)=>new Promise((_resolve,reject)=>{
    calls++;
    opts.signal.addEventListener('abort',()=>{aborted=true;reject(Error('aborted'));},{once:true});
  });
  const result=await c.run(hang);
  assert.equal(result.reason,'timeout');
  assert.equal(result.receipt.state,'held');
  assert.equal(aborted,true);
  await assert.rejects(c.run(hang));
  assert.equal(calls,1);
});
