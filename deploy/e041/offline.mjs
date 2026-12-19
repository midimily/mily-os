// Exercises the exact trial adapter and reservation without contacting a provider.
import {mkdtempSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {CostLedger,USD} from '../../p0/analysis/cost.mjs';
import {prepareTrial,reviewTrial,runTrial,trialReceipt} from '../../p0/analysis/trial.mjs';

const dir=realpathSync(mkdtempSync(join(tmpdir(),'mily-synthetic-')));
try {
  const clock=()=>Date.UTC(2026,11,19,2);
  new CostLedger(join(dir,'cost.sqlite'),{clock}).close();
  const plan=prepareTrial(dir,{model:'fixture-2026-01-01',inputRate:500,outputRate:1000,dailyLimitNanoUsd:USD},clock());
  const {trialId,digest}=plan;
  assert.deepEqual(reviewTrial(dir,trialId,clock()),plan);
  let count=0;
  const options={clock,readKey:()=>'sk-'+'fixture'.repeat(4),transport:(url,options)=>{
    count++;
    assert.equal(trialReceipt(dir,trialId).state,'held');
    assert.equal(url,'https://api.openai.com/v1/responses');
    const body=JSON.parse(options.body),findings=JSON.parse(body.input);
    assert.equal(body.store,false);
    assert.deepEqual(body.tools,[]);
    assert.deepEqual(findings.map(f=>f.code),['failed_outcomes','unknown_outcomes','backlog']);
    assert.ok(findings.every(f=>Object.keys(f).length===2&&/^[a-f0-9]{24}$/.test(f.ref)));
    const priority=findings.map(f=>f.ref);
    return Response.json({model:body.model,status:'completed',usage:{input_tokens:200,output_tokens:25,total_tokens:225},
      output:[{type:'message',role:'assistant',status:'completed',
        content:[{type:'output_text',text:JSON.stringify({priority})}]}]});
  }};
  const result=await runTrial(dir,trialId,digest,options);
  assert.equal(result.status,'ranked');
  assert.equal(result.receipt.amountNanoUsd,125000);
  await assert.rejects(runTrial(dir,trialId,digest,options));
  assert.equal(count,1);
  console.log(JSON.stringify({mode:'offline',mockCalls:count,replay:'blocked',externalRequests:0,chargedUsd:0}));
} finally {rmSync(dir,{recursive:true,force:true});}
