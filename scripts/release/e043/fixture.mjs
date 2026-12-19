// Offline Linux lab only, bundled separately from the signed platform web process.
import {CostLedger} from '../../../p0/analysis/cost.mjs';
import {snapshotCosts,rehearseCosts} from '../../../p0/analysis/recovery.mjs';
import {snapshotPlatform,verifySnapshot} from '../../../p0/platform/recovery.mjs';
import {mkdirSync,readdirSync} from 'node:fs';
import assert from 'node:assert/strict';

process.umask(0o077);
assert.equal(process.cwd(),'/lab');
assert.equal(process.getuid(),1000);
assert.deepEqual(readdirSync('/sys/class/net'),['lo']);
const now=Date.now();
const [mode,pin]=process.argv.slice(2);
if(mode==='seed'){
  const source='/lab/fixture-cost';
  mkdirSync(source);
  mkdirSync('/lab/vault');
  const db=new CostLedger(source+'/cost.sqlite');
  const budget=db.budget('fixture',{model:'fixture-2026-03-17',inputRate:750,outputRate:4500,
    inputCeiling:8192,dailyCalls:3,validUntil:now+900000});
  budget.reserve('4'.repeat(64),now);
  budget.settle('4'.repeat(64),{input:202,output:65});
  budget.reserve('5'.repeat(64),now);
  db.close();
  const costs=await snapshotCosts(source,'/lab/vault',now);
  const resources=await snapshotPlatform('/lab/isolated/resources/platform.sqlite','/lab/vault');
  await verifySnapshot(resources.dir,resources.pin);
  console.log(JSON.stringify({costs:costs.dir,pin:costs.pin,resources:resources.dir}));
}else{
  assert.equal(mode,'verify');
  const restored=rehearseCosts('/lab/retrieved/costs',pin,'/lab/vault',now);
  const b=restored.budget;
  assert.equal(restored.promoted,false);
  assert.equal(b.pending,true);
  assert.equal(b.settledNanoUsd,444000);
  assert.equal(b.reservedNanoUsd,7296000);
  assert.equal(b.remainingNanoUsd,9992260000);
  console.log(JSON.stringify({pending:true,remainingNanoUsd:b.remainingNanoUsd}));
}
