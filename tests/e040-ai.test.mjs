import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,existsSync,symlinkSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {CostLedger,USD} from '../p0/analysis/cost.mjs';
import {checkTrialPolicy} from '../p0/analysis/platform.mjs';
import {root} from '../scripts/lib/foundation.mjs';

const now=Date.UTC(2026,11,19,3);
const scope={businessId:'demo-queue',environment:'test',installationId:'example',resources:['delivery-job']};
const policy={enabled:false,model:'fixture-2026-01-01',validUntil:now+600000,inputRate:500,outputRate:1000,
  dailyCalls:1,dailyLimitNanoUsd:USD,inputCeiling:8192,scopes:[scope]};
function lab(t) {
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'trial-policy-'))),file=join(dir,'cost.sqlite');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const save=(patch={})=>writeFileSync(join(dir,'policy.json'),JSON.stringify({...policy,...patch}),{mode:0o600});
  save();
  return {dir,file,save};
}

test('E040 AI preflight works without a model key, never initializes or spends and checks UTC holds',t=>{
  const {dir,file,save}=lab(t);
  assert.throws(()=>checkTrialPolicy(dir,now));
  assert.equal(existsSync(file),false);
  symlinkSync('missing',join(dir,'openai.json'));
  const ledger=new CostLedger(file,{clock:()=>now});
  t.after(()=>ledger.close());
  const before=readFileSync(file);
  const status=checkTrialPolicy(dir,now);
  assert.equal(status.policyCheck,'matched');
  assert.equal(status.switchEnabled,false);
  assert.equal(status.maxReservationNanoUsd,4352000);
  assert.equal(status.monthlyWarningUsd,6);
  assert.equal(status.monthlyLimitUsd,10);
  assert.equal(status.authorization,'not_checked');
  assert.deepEqual(readFileSync(file),before);
  assert.doesNotMatch(JSON.stringify(status),/demo-queue|delivery-job|fixture/);
  const live=ledger.budget('example',policy);
  live.reserve('a'.repeat(64),now);
  assert.deepEqual(checkTrialPolicy(dir,now).issues,['unsettled_charge','budget_exhausted']);
  save({validUntil:now+40*86400000});
  assert.deepEqual(checkTrialPolicy(dir,now+31*86400000).issues,['unsettled_charge']);
  live.settle('a'.repeat(64),{input:100,output:30});
  assert.deepEqual(checkTrialPolicy(dir,now).issues,['budget_exhausted']);
  assert.deepEqual(checkTrialPolicy(dir,now-86400000).issues,['clock_regression']);
  assert.deepEqual(checkTrialPolicy(dir,now+86400000).issues,[]);
});

test('E040 AI preflight rejects non-test scope, implicit caps, expired pricing and excess requests',t=>{
  const {dir,file,save}=lab(t);
  new CostLedger(file,{clock:()=>now}).close();
  for(const [change,reason] of [
    [{scopes:[{...scope,environment:'production'}]},'single_test_scope_required'],
    [{scopes:[scope,scope]},'single_test_scope_required'],
    [{scopes:[{...scope,resources:[]}]},'single_test_scope_required'],
    [{dailyLimitNanoUsd:undefined},'daily_cap_required'],
    [{dailyLimitNanoUsd:1},'budget_exhausted'],
    [{validUntil:now},'policy_expired'],
    [{enabled:'yes'},'invalid_switch'],
    [{dailyCalls:2},'one_call_required']
  ]) {
    save(change);
    const status=checkTrialPolicy(dir,now);
    assert.equal(status.policyCheck,'hold');
    assert.deepEqual(status.issues,[reason]);
  }
  save({model:'unversioned'});
  assert.throws(()=>checkTrialPolicy(dir,now),/invalid_price_policy/);
});

test('E040 unpacked project → registry → Responses mock → revoked analyst, no provider access',()=>{
  const run=execFileSync(process.execPath,[join(root,'scripts/platform-ai-preview.mjs')],{encoding:'utf8',stdio:'pipe'});
  const result=JSON.parse(run);
  assert.equal(result.provider,'simulated');
  assert.equal(result.simulatedCalls,1);
  assert.equal(result.externalRequests,0);
  assert.equal(result.chargedUsd,0);
  assert.deepEqual(result.ack,['stored','duplicate','stored']);
  assert.equal(result.afterRevoke,'local_only');
  assert.equal(result.zeroSample,'local_only');
  assert.deepEqual(result.priority,['failed_outcomes','unknown_outcomes','backlog']);
  assert.doesNotMatch(run,/sk-|authorization|secret|Bearer|demo-queue|delivery-job/);
});
