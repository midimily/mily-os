import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chmodSync,mkdtempSync,realpathSync,rmSync,readFileSync,symlinkSync,writeFileSync} from 'node:fs';
import {CostLedger,MONTHLY_LIMIT,MONTHLY_WARNING} from '../p0/analysis/cost.mjs';
import {IdentityStore} from '../p0/identity/store.mjs';
import {readUsage,readProjection,summarizeUsage} from '../p0/platform/usage.mjs';
import {usd} from '../p0/alpha/usage-panel.js';

const now=Date.UTC(2026,11,19,12);
const row={day:'2026-12-19',model:'gpt-5.4-mini-2026-03-17',calls:1,held:0,input:202,output:65,settled:444000,reserved:0};
const sample=(rows=[row])=>({format:1,asOf:now,pending:false,rows});
const scope={businessId:'vite-ai',environment:'production'};
function folder(t) {
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'cost-summary-')));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  chmodSync(dir,0o750);
  return dir;
}
function publish(dir) {
  execFileSync('python3',['-I','-B','-c',`
import time,runpy,sys
from pathlib import Path
m=runpy.run_path("deploy/e041/usage.py")
time.time_ns=lambda: ${now}*1000000
d=Path(sys.argv[1])
m['export'](d/'cost.sqlite',d/'summary.json')
`,dir],{stdio:'pipe'});
}

test('E041 snapshot from a real settled SQLite ledger matches the trial and leaves the private file intact',t=>{
  const dir=folder(t),file=join(dir,'cost.sqlite');
  const ledger=new CostLedger(file,{clock:()=>now});
  const budget=ledger.budget('never-display-scope',{model:row.model,inputRate:750,outputRate:4500,
    inputCeiling:8192,dailyCalls:1,validUntil:now+10000});
  const request='a'.repeat(64);
  budget.reserve(request,now);
  publish(dir);
  const held=summarizeUsage(readProjection(dir),now);
  assert.equal(held.pending,true);
  assert.equal(held.periods[0].reserved,7296000);
  assert.equal(held.periods[0].settled,0);
  budget.settle(request,{input:202,output:65});
  const status=ledger.status(now);
  ledger.close();
  const original=readFileSync(file);
  publish(dir);
  const report=readProjection(dir);
  assert.deepEqual(report,sample());
  const data=summarizeUsage(report,now),p=data.periods[0];
  assert.equal(data.warning,MONTHLY_WARNING);
  assert.equal(data.limit,MONTHLY_LIMIT);
  assert.equal(p.remaining,status.remainingNanoUsd);
  assert.equal(usd(p.remaining),'$9.999556');
  assert.equal(usd(p.settled),'$0.000444');
  assert.equal(usd(1),'$0.000000001');
  assert.equal(usd(0),'$0.00');
  assert.deepEqual(readFileSync(file),original);
  const db=new DatabaseSync(file);
  db.exec('UPDATE analysis_cost SET amount=1');
  db.close();
  assert.throws(()=>publish(dir));
  assert.throws(()=>readProjection(dir));
});

test('E041 grants require both the platform operator and production membership, rechecking after reading',t=>{
  const store=new IdentityStore(join(folder(t),'identity.sqlite'));
  t.after(()=>store.close());
  store.enroll({subjects:['operator','reader'],businesses:[{id:'vite-ai',environment:'production',name:'test'}],
    grants:['operator','reader'].map(subject=>({subject,...scope}))});
  const login=id=>store.redeem(store.issue(id,id+':'+Buffer.alloc(32,7).toString('base64'))).token;
  const operator=login('operator'),reader=login('reader');
  let reads=0;
  function get(token,source=()=>{reads++;return sample();}){return readUsage(store,token,source,()=>now);}
  assert.throws(()=>get(reader),{status:404});
  assert.throws(()=>get('anonymous'));
  assert.equal(reads,0);
  assert.equal(get(operator).state,'available');
  assert.throws(()=>get(operator,()=>{store.revoke('operator',scope);return sample();}));
  assert.throws(()=>get(operator));
  assert.equal(reads,1);
});

test('E041 monthly totals and warning use UTC settlements, prior holds freeze globally',()=>{
  const model='fixture-2026-03-17';
  const data=sample([{...row,model,settled:MONTHLY_WARNING},{...row,day:'2026-12-03'},
    {...row,day:'2026-11-30',held:1,input:0,output:0,reserved:7296000,settled:0},row]);
  data.pending=true;
  const result=summarizeUsage(data,now),[current,previous]=result.periods;
  assert.equal(current.warning,true);
  assert.equal(current.models.length,2);
  assert.equal(current.days[0].calls,2);
  assert.equal(current.input,606);
  assert.equal(previous.held,1);
  assert.equal(current.reserved,0);
  assert.equal(result.pending,true);
  assert.equal(summarizeUsage(sample([]),now).periods[0].calls,0);
  const dec31=Date.UTC(2026,11,31,23,59,59);
  assert.equal(summarizeUsage({...sample(),asOf:dec31},dec31+1000).state,'stale');
  const jan=summarizeUsage({...sample(),asOf:dec31+1000},dec31+1000);
  assert.equal(jan.periods[1].month,'2026-12');
  assert.equal(jan.periods[1].settled,444000);
});

test('E041 never presents malformed, stale, missing or forged snapshots as current zero cost',t=>{
  assert.deepEqual(summarizeUsage(sample(),now+240000),{state:'stale'});
  for(const input of [sample([row,row]),sample([{...row,settled:-1}]),sample([{...row,input:0.1}]),
    sample([{...row,day:'2026-12-20'}]),sample([{...row,model:'raw payload'}]),
    sample([{...row,settled:100_000_000_001}]),{...sample(),asOf:now+100}])
    assert.throws(()=>summarizeUsage(input,now));
  const dir=folder(t),path=join(dir,'summary.json');
  const store={beginBusinessMonitoringRead:()=>({subject:'operator',business:{id:'vite-ai',environment:'production'}}),
    finishBusinessMonitoringRead:()=>{}};
  const state=()=>readUsage(store,'approved',()=>readProjection(dir),()=>now);
  assert.deepEqual(state(),{state:'unavailable'});
  const other=join(dir,'other');
  writeFileSync(other,JSON.stringify(sample()),{mode:0o640});
  symlinkSync(other,path);
  assert.deepEqual(state(),{state:'unavailable'});
  rmSync(path);
  writeFileSync(path,JSON.stringify(sample()),{mode:0o600});
  assert.deepEqual(state(),{state:'unavailable'});
  chmodSync(path,0o640);
  assert.equal(state().state,'available');
  writeFileSync(path,'x'.repeat(65537));
  assert.deepEqual(state(),{state:'unavailable'});
});

test('a historical month above the reduced limit remains visible with zero spendable dollars',()=>{
  const data=summarizeUsage(sample([{...row,settled:12_000_000_000}]),now);
  assert.equal(data.periods[0].remaining,0);
  assert.equal(data.periods[0].warning,true);
  assert.equal(data.periods[0].settled,12_000_000_000);
  assert.equal(data.limit,10_000_000_000);
});
