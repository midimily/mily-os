import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,mkdtempSync,realpathSync,rmSync,writeFileSync,readdirSync,appendFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {CostLedger,USD} from '../p0/analysis/cost.mjs';
import {snapshotCosts,rehearseCosts} from '../p0/analysis/recovery.mjs';

const now=Date.UTC(2026,11,19,11);
function fixture(t){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'ledger-recovery-')));
  t.after(()=>rmSync(root,{force:true,recursive:true}));
  const source=mkdtempSync(join(root,'private-')),file=join(source,'cost.sqlite');
  const db=new CostLedger(file,{clock:()=>now});
  const policy={model:'fixture-2026-03-17',inputRate:750,outputRate:4500,inputCeiling:8192,
    dailyCalls:3,validUntil:now+900000};
  return {source,root,file,db,policy};
}

test('E042 isolated cost restore preserves exact usage, warning and an earlier-month unsettled hold',async t=>{
  const {root,source,db,policy}=fixture(t);
  const budget=db.budget('fixture',policy);
  const charge=db.budget('fixture',{...policy,inputRate:1000000});
  charge.reserve('1'.repeat(64),now);
  charge.settle('1'.repeat(64),{input:6000,output:0});
  budget.reserve('2'.repeat(64),now);
  budget.settle('2'.repeat(64),{input:202,output:65});
  budget.reserve('3'.repeat(64),now);
  writeFileSync(join(source,'trial-private.json'),'not for transfer');
  writeFileSync(join(source,'key.txt'),'fixture');
  const prior=db.status(now);
  db.close();
  const snap=await snapshotCosts(source,root,now);
  assert.deepEqual(readdirSync(snap.dir),['cost.sqlite']);
  assert.deepEqual(snap.budget,prior);
  assert.equal(prior.warningActive,true);
  assert.ok(prior.warningDelivery);
  assert.equal(prior.remainingNanoUsd,4*USD-444000-7296000);
  const verified=rehearseCosts(snap.dir,snap.pin,root,now);
  assert.equal(verified.content,snap.content);
  assert.equal(verified.promoted,false);
  assert.deepEqual(verified.budget,prior);
  const next=rehearseCosts(snap.dir,snap.pin,root,Date.UTC(2027,0,2));
  assert.equal(next.budget.calls,0);
  assert.equal(next.budget.pending,true);
  assert.equal(next.content,snap.content);
  assert.equal(next.latest,'not_checked');
  assert.equal(readdirSync(root).length,2);
});

test('E042 independent pin, schema, arithmetic and exclusive private recovery directory are mandatory',async t=>{
  const {root,source,db,file,policy}=fixture(t);
  const budget=db.budget('fixture',policy);
  budget.reserve('4'.repeat(64),now);
  budget.settle('4'.repeat(64),{input:202,output:65});
  db.close();
  const snap=await snapshotCosts(source,root,now);
  assert.throws(()=>rehearseCosts(snap.dir,'0'.repeat(64),root,now));
  assert.throws(()=>rehearseCosts(snap.dir,snap.pin,snap.dir,now));
  appendFileSync(join(snap.dir,'cost.sqlite'),'tamper');
  assert.throws(()=>rehearseCosts(snap.dir,snap.pin,root,now));
  const edit=new DatabaseSync(file);
  edit.exec('UPDATE analysis_cost SET amount=0');
  await assert.rejects(snapshotCosts(source,root,now));
  edit.exec('UPDATE analysis_cost SET amount=444000; CREATE TABLE unexpected(raw)');
  edit.close();
  await assert.rejects(snapshotCosts(source,root,now));
  assert.equal(readdirSync(root).length,2);
  chmodSync(root,0o755);
  await assert.rejects(snapshotCosts(source,root,now));
});

import {coldCosts} from '../deploy/e042/cold.mjs';
test('E042-B pairs independent pins with the platform transaction and refuses stale costs, including identical totals',async t=>{
  const {source,db,policy,file}=fixture(t),tx='a'.repeat(32),inventory='3'.repeat(64);
  const budget=db.budget('fixture',policy);
  budget.reserve('a'.repeat(64),now);
  db.close();
  const run=(action,pin,inv=inventory)=>coldCosts(source,action,tx,inv,pin,now);
  await assert.rejects(run('cold-check','1'.repeat(64)));
  const seal=await run('cold-seal');
  assert.equal(seal.pending,true);
  assert.equal(seal.limitNanoUsd,10_000_000_000);
  assert.equal(seal.promoted,false);
  assert.deepEqual(await run('cold-check',seal.pin),seal);
  assert.deepEqual(await run('cold-seal'),seal);
  await assert.rejects(run('cold-check','0'.repeat(64)));
  await assert.rejects(run('cold-check',seal.pin,'4'.repeat(64)));
  const edit=new DatabaseSync(file);
  edit.exec("UPDATE analysis_cost SET scope='different'");
  edit.close();
  await assert.rejects(run('cold-check',seal.pin));
  await assert.rejects(run('cold-seal'));
  assert.deepEqual(readdirSync(join(source,'cold-'+tx)),['cost.sqlite']);
});
test('R3 preserves legitimate R2 spend over the new cap and rejects all new reservations until UTC rollover',async t=>{
  const {root,source,db,file,policy}=fixture(t);
  db.close();
  const old=new DatabaseSync(file);
  old.prepare('INSERT INTO analysis_cost VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run('a'.repeat(64),'test','2026-12-18',policy.model,2000000,4500,8192,6000,0,12*USD,0);
  old.close();
  const ledger=new CostLedger(file,{clock:()=>now,existing:true});
  const budget=ledger.budget('new',{...policy,validUntil:Date.UTC(2027,1,1)});
  assert.equal(ledger.status().remainingNanoUsd,0);
  assert.throws(()=>budget.reserve('b'.repeat(64),now),/budget_exhausted/);
  const saved=await snapshotCosts(source,root,now);
  assert.equal(saved.budget.settledNanoUsd,12*USD);
  assert.equal(saved.budget.remainingNanoUsd,0);
  budget.reserve('b'.repeat(64),Date.UTC(2027,0,1));
  ledger.close();
});
