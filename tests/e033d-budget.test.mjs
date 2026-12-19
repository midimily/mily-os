import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync,realpathSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {CostLedger,MONTHLY_WARNING,MONTHLY_LIMIT,USD,withinBudget} from '../p0/analysis/cost.mjs';
import {readOperatorBudget} from '../p0/analysis/platform.mjs';
import {relay,budgetRelay} from '../p0/platform/notifications.mjs';

const jan=Date.UTC(2026,0,31,23,59,55),feb=Date.UTC(2026,1,1);
const price={model:'fixture-2026-01-01',dailyCalls:50,inputCeiling:8192,
  inputRate:750_000,outputRate:749_999,validUntil:Date.UTC(2030,0,1)};
const four={...price,inputRate:480_000,outputRate:265_000};
const id=n=>n.toString(16).padStart(64,'0');
function setup(t,now=jan) {
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'mily-budget-'));
  const path=join(dir,'cost.sqlite'),warnings=[];
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const open=(options={})=>{
    const ledger=new CostLedger(path,{clock:()=>now,onWarning:w=>warnings.push(w),...options});
    t.after(()=>ledger.close());
    return ledger;
  };
  return {dir,path,warnings,open,move:when=>{now=when;}};
}
function charge(db,n,scope,input,output,policy=price,at=jan) {
  const b=db.budget(scope,policy);
  b.reserve(id(n),at);
  return b.settle(id(n),{input,output});
}

test('the USD 6 warning uses settled spend across scopes, excluding holds down to one nano-dollar',t=>{
  const {open,warnings,dir}=setup(t);
  const a=open(),b=open();
  assert.equal(MONTHLY_WARNING,6*USD);
  assert.equal(MONTHLY_LIMIT,10*USD);
  assert.equal(charge(a,1,'a',7999,1),MONTHLY_WARNING-1);
  const tiny=b.budget('b',{...price,inputRate:1,outputRate:1});
  tiny.reserve(id(2),jan);
  const held=readOperatorBudget(dir,jan);
  assert(held.committedNanoUsd>MONTHLY_WARNING);
  assert.equal(held.settledNanoUsd,MONTHLY_WARNING-1);
  assert.equal(held.reservedNanoUsd,8448);
  assert.equal(held.warningActive,false);
  assert.equal(a.status().warningDelivery,null);
  assert.throws(()=>tiny.settle(id(2),undefined),/unverified_usage/);
  assert.equal(warnings.length,0);
  tiny.settle(id(2),{input:1,output:0});
  const s=a.status();
  assert.equal(s.warningActive,true);
  assert.equal(s.warningThresholdNanoUsd,6*USD);
  assert.equal(s.remainingNanoUsd,4*USD);
  assert.equal(s.warningDelivery.state,'pending');
  assert.equal(warnings.length,1);
  assert.throws(()=>tiny.settle(id(2),{input:1,output:0}),/not_reserved/);
  const restarted=open({existing:true});
  assert.equal(charge(restarted,3,'c',8192,256,four),4*USD);
  assert.equal(b.status().remainingNanoUsd,0);
  assert.throws(()=>tiny.reserve(id(4),jan),/budget_exhausted/);
  assert.equal(warnings.length,1);
});

test('over-threshold settlement and queue insertion are atomic, and logging failure never double-charges',t=>{
  const {path,open}=setup(t);
  let count=0;
  const ledger=open({onWarning(){count++;throw Error('log unavailable');}});
  const raw=new DatabaseSync(path);
  t.after(()=>raw.close());
  const b=ledger.budget('a',price);
  b.reserve(id(1),jan);
  raw.exec("CREATE TRIGGER refuse BEFORE INSERT ON deliveries BEGIN SELECT RAISE(ABORT,'queue_failure'); END");
  assert.throws(()=>b.settle(id(1),{input:8100,output:0}),/queue_failure/);
  assert.equal(ledger.status().pending,true);
  assert.equal(ledger.status().settledNanoUsd,0);
  assert.equal(count,0);
  raw.exec('DROP TRIGGER refuse');
  assert.equal(b.settle(id(1),{input:8100,output:0}),6.075*USD);
  assert.equal(count,1);
  assert.equal(ledger.status().pending,false);
  assert.equal(ledger.status().warningActive,true);
  assert.equal(ledger.status().warningDelivery.state,'pending');
});

test('a late settlement belongs to the reservation month, and a new UTC month has its own warning',async t=>{
  const {open,move,warnings}=setup(t),ledger=open();
  const budget=ledger.budget('a',price);
  budget.reserve(id(1),jan);
  move(feb);
  assert.equal(ledger.status().pending,true);
  budget.settle(id(1),{input:8000,output:0});
  assert.equal(ledger.status(jan).warningActive,true);
  assert.equal(ledger.status().warningActive,false);
  assert.equal(ledger.status().warningDelivery,null);
  assert.equal(ledger.status().remainingNanoUsd,10*USD);
  assert.equal(await ledger.flushWarning(()=>true),null);
  charge(ledger,2,'a',8000,0,price,feb);
  assert.deepEqual(warnings.map(x=>x.month),['2026-01','2026-02']);
  const sent=[];
  await ledger.flushWarning((channel,event)=>{sent.push(event);return true;});
  assert.deepEqual(sent.map(e=>e.id),['openai-budget-2026-02.threshold_reached']);
});

test('persisted warnings fail over independently with stable IDs and no business data',async t=>{
  const {open}=setup(t),a=open(),b=open();
  charge(a,1,'secret-installation',8000,0);
  const calls=[];
  const failure=await b.flushWarning((channel,e)=>{calls.push([channel,e]);return false;});
  assert.equal(failure.state,'pending');
  assert.equal(await a.flushWarning(()=>true,jan+100),null);
  // The last few seconds of a month should not trigger the next month's dispatch.
  assert.equal(await a.flushWarning(()=>true,feb),null);
  assert.equal(calls.length,2);
  assert.equal(calls[0][1].id,calls[1][1].id);
  assert.doesNotMatch(JSON.stringify(calls),/secret-installation|fixture|token|request|scope/);
  const c=setup(t,jan-3600000), first=c.open();
  charge(first,1,'a',8000,0,price,jan-3600000);
  const seen=[];
  const send=async (channel,e)=>{
    seen.push(channel);
    assert.equal(e.target,'openai_budget');
    assert.equal(e.reason,'monthly_spend_6_usd');
    return channel==='backup';
  };
  const other=c.open();
  const outcomes=await Promise.all([first.flushWarning(send),other.flushWarning(send)]);
  assert.equal(outcomes.filter(Boolean).length,1);
  assert.deepEqual(seen,['primary','backup']);
  assert.equal(other.status().warningDelivery.state,'accepted');
  assert.equal(await c.open().flushWarning(send),null);
  const cfg={primary:{origin:'https://primary.invalid',token:'a'.repeat(32)},
    backup:{origin:'https://backup.invalid',token:'b'.repeat(32)}};
  let requests=0;
  assert.equal(await relay(cfg,()=>{requests++;})('primary',calls[0][1]),false);
  assert.equal(await budgetRelay(cfg,()=>{requests++;})('primary',{target:'entry'}),false);
  assert.equal(requests,0);
});

test('budget relay rejects mismatched primary ACK and records the backup receipt without sending spend or scope',async t=>{
  const {open,dir}=setup(t);
  const ledger=open(),requests=[];
  charge(ledger,1,'private-scope',8100,0);
  const cfg={primary:{origin:'https://first.invalid',token:'a'.repeat(32)},
    backup:{origin:'https://other.invalid',token:'b'.repeat(32)}};
  const transmit=(url,opts,reply)=>Object.assign(new EventEmitter(),{
    destroy(){},
    end(body) {
      const e=JSON.parse(body);
      requests.push({url,headers:opts.headers,body:e});
      const id=requests.length===1?'unrelated':e.id;
      const res=Readable.from([Buffer.from(JSON.stringify({accepted:true,id}))]);
      reply(Object.assign(res,{complete:true,statusCode:200,headers:{'content-type':'application/json'}}));
    }
  });
  await ledger.flushWarning(budgetRelay(cfg,transmit));
  assert.equal(requests.length,2);
  for(const [i,route] of [cfg.primary,cfg.backup].entries()) {
    const {url,headers,body}=requests[i];
    assert.equal(url,route.origin+'/v1/platform-events');
    assert.equal(headers.authorization,'Bearer '+route.token);
    assert.equal(headers['idempotency-key'],'openai-budget-2026-01.threshold_reached');
    assert.equal(body.id,headers['idempotency-key']);
    assert.deepEqual(Object.keys(body).sort(),['action','confirmedAt','format','id','incident','reason','target']);
  }
  const receipt=readOperatorBudget(dir,jan).warningDelivery;
  assert.equal(receipt.channel,'backup');
  assert.equal(receipt.state,'accepted');
});

test('upgrading an existing high-spend month records one warning and the operator CLI does not create a ledger',async t=>{
  const now=Date.now();
  const {path,dir,open,warnings}=setup(t,now);
  const run=()=>spawnSync(process.execPath,['scripts/platform-budget.mjs',dir],{encoding:'utf8'});
  assert.equal(run().status,2);
  assert(!existsSync(path));
  const db=open();
  charge(db,1,'private',8000,0,{...price,validUntil:now+86400000},now);
  const raw=new DatabaseSync(path);
  raw.exec('DROP TABLE deliveries');
  raw.close();
  warnings.length=0;
  const result=run();
  assert.equal(result.status,0);
  assert.match(result.stdout,/已达预警线/);
  assert.match(result.stdout,/尚无预警记录/);
  assert.match(result.stdout,/\$6\.00/);
  assert.match(result.stdout,/\$4\.00/);
  assert.doesNotMatch(result.stdout,/private|fixture/);
  assert.equal(open({existing:true}).status().warningDelivery.state,'pending');
  assert.match(run().stdout,/尚无渠道回执/);
  await db.flushWarning(()=>true);
  assert.match(run().stdout,/主渠道已确认/);
  open({existing:true});
  assert.equal(warnings.length,1);
});

test('the default platform warning is visible once without channels, a model key or a policy',t=>{
  const {path,dir,open}=setup(t);
  charge(open(),1,'private-scope',8000,0);
  const raw=new DatabaseSync(path);
  raw.exec('DROP TABLE deliveries');
  raw.close();
  const child=spawnSync(process.execPath,['--input-type=module','-e',`
    import {platformAnalysis} from './p0/analysis/platform.mjs';
    process.on('warning',w=>{
      if(w.code==='MILY_OPENAI_MONTHLY_WARNING') console.log(w.message);
    });
    for(let i=0;i<2;i++) {
      const service=platformAnalysis(null,process.argv[1],{clock:()=>Date.UTC(2026,0,31,23,59,55)});
      service.close();
    }
  `,dir],{encoding:'utf8',timeout:10000});
  assert.equal(child.status,0);
  assert.match(child.stdout,/^OpenAI 2026-01 UTC .*6 美元.*10 美元。\n$/);
  assert.doesNotMatch(child.stdout,/private-scope|fixture/);
});

test('a one nanodollar overrun blocks dispatch before the month is exhausted',()=>{
  const terms={dailyCalls:1,dailyLimit:10000000,max:7296000};
  const state={todayCalls:0,todayNanoUsd:0,remainingNanoUsd:7296000};
  assert.equal(withinBudget(state,terms),true);
  assert.equal(withinBudget({...state,remainingNanoUsd:7295999},terms),false);
});
