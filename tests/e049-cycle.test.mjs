import test from 'node:test';
import assert from 'node:assert/strict';
import {CostLedger,MONTHLY_LIMIT} from '../p0/analysis/cost.mjs';
import {analyzeCycle,requestFor} from '../p0/analysis/cycle.mjs';
import {cycleScope,cycleModel,cycleMs,evidenceCodes} from '../p0/platform/cycle.mjs';
import {validateReport,projectCycle,cycleBinding} from '../p0/platform/cycle-bridge.mjs';
import {groups} from '../p0/alpha/product.mjs';

const start=Date.UTC(2027,0,31);
const key=()=>'sk-'+'z'.repeat(30);
const sample=at=>({scope:cycleScope,binding:'1'.repeat(64),at,until:at+86400000,codes:['backlog','task_off']});
function response(priority=['backlog']){
  return Response.json({model:cycleModel,status:'completed',service_tier:'default',
    usage:{input_tokens:200,output_tokens:60,total_tokens:260},
    output:[{type:'message',role:'assistant',status:'completed',
      content:[{type:'output_text',text:JSON.stringify({priority})}]}]});
}
function setup(t){
  const fixture={at:start,hits:0};
  const clock=()=>fixture.at;
  const ledger=new CostLedger(':memory:',{clock});
  t.after(()=>ledger.close());
  fixture.run=(overrides={})=>analyzeCycle({sample:sample(clock()),ledger,key,clock,transport:async (url,opt)=>{
    ++fixture.hits;
    assert.equal(url,'https://api.openai.com/v1/responses');
    assert.equal(opt.redirect,'error');
    assert.deepEqual(JSON.parse(opt.body).tools,[]);
    assert.equal(JSON.parse(opt.body).store,false);
    assert.doesNotMatch(opt.body,/vite-ai|production|sk-|tenant|1{32}/);
    return response();
  },...overrides});
  return Object.assign(fixture,{ledger});
}
test('E049 UTC day 288 synthetic calls, durable slots and no production data in request',async t=>{
  const f=setup(t);
  for(let n=0;n<288;n++){
    f.at=start+n*cycleMs+15000;
    const out=await f.run();
    assert.equal(out.state,'ranked');
    assert.equal(validateReport(out,out.binding,f.at).priority[0],'backlog');
    assert.equal(validateReport(out,'2'.repeat(64),f.at),null);
    assert.equal(validateReport(out,out.binding,f.at+600000).state,'stale');
    assert.equal((await f.run()).state,n===287?'limit':'repeated');
  }
  assert.equal(f.hits,288);
  assert.equal(f.ledger.status().settledNanoUsd,288*115000);
  f.at+=cycleMs;
  assert.equal(f.ledger.status().calls,0);
  assert.equal((await f.run()).state,'ranked');
});
test('E049 unknown spend blocks concurrent invocation, restart and new month',async t=>{
  const f=setup(t);
  const blocked=f.run({transport:async()=>{throw Error('timeout');}});
  assert.equal((await f.run()).state,'pending');
  assert.equal((await blocked).state,'pending');
  assert.equal(f.ledger.status().reservedNanoUsd,1958400);
  f.at+=86400000;
  assert.equal((await f.run()).state,'pending');
  assert.equal(f.hits,0);
});
test('E049 shared monthly stop and warning apply before key or transport',async t=>{
  const f=setup(t);
  const prior=f.ledger.budget('a'.repeat(64),{model:cycleModel,inputRate:1220664,outputRate:1,
    inputCeiling:8192,dailyCalls:1,validUntil:start+3600000});
  prior.reserve('b'.repeat(64),start);
  prior.settle('b'.repeat(64),{input:8192,output:10});
  const s=f.ledger.status();
  assert(s.warningActive&&s.committedNanoUsd<=MONTHLY_LIMIT);
  assert.equal((await f.run({key:()=>assert.fail()})).state,'limit');
  assert.equal(f.hits,0);
});
test('E049 bad projection, invalid selections and untrusted free text never appear as advice',async t=>{
  const f=setup(t);
  for(const codes of [['sensitive text'],['observe','backlog'],['pulse','pulse'],['constructor']])
    assert.throws(()=>requestFor(codes));
  for(const change of [{scope:'vite-ai/test'},{at:start-16000},{until:start+5000}])
    await assert.rejects(f.run({sample:{...sample(start),...change}}));
  assert.equal((await f.run({key:()=>''})).state,'key');
  const result=await f.run({transport:async()=>response(['unknown free text'])});
  assert.equal(result.state,'invalid');
  assert.deepEqual(result.priority,[]);
  assert.equal(f.ledger.status().settledNanoUsd,115000);
  assert.equal(f.hits,0);
});
test('E049 project only active production, redact source and handle stale business evidence',()=>{
  const scope={businessId:'vite-ai',environment:'production'};
  const q={plan:'p',issuedAt:start-1000,expiresAt:start+86400000,remaining:319,
    point:{quality:'partial',observedAt:start,receivedAt:start,expiresAt:start+10000,
      value:{lastHeartbeatAt:start,lastSuccessAt:null,backlog:1,oldestPendingAgeSeconds:800}}};
  const read=host=>(s,t)=>({scope,evaluatedAt:t,dataMode:host?'installed_host':'installed_application',
    summaryScope:host?'host-only':'configured-application-only',source:{state:'enabled',installationId:'vite-ai-production-a'},
    checks:(host?groups.host:groups.service.concat(groups.task)).map(checkId=>({checkId,status:'unknown',
      reason:'expired',ttlMs:1000,observedAt:null,receivedAt:null}))});
  const context={receiver:{read:read(true),readApplication:read(false),activeId:()=> 'vite-ai-production-a'},
    resources:{queueEvidence:()=>q},pulse:{report:()=>({status:'ready'})}};
  const p=projectCycle(context,start);
  assert.equal(p.binding,cycleBinding(q));
  assert.deepEqual(p.codes,['expired','renew','success_missing','backlog_long']);
  assert(!JSON.stringify(p).includes('vite-ai-production-a'));
  context.receiver.activeId=()=>null;
  assert.equal(projectCycle(context,start),null);
  context.resources.queueEvidence=()=>null;
  assert.equal(projectCycle(context,start),null);
  assert(evidenceCodes([],q,start+20000).includes('queue_missing'));
});
