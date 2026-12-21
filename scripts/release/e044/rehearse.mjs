// Exercise the 1.1.0 -> 1.2.0 switch in a disposable local registry with fresh lab keys.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {installTest} from '../e039/test-install.mjs';
import {scope} from '../../../deploy/e034/policy.mjs';
import {PlatformRegistry} from '../../../p0/platform/registry.mjs';
import {openActivation} from '../../../p0/platform/activation.mjs';
import {hash,prepare,validateDraft} from '../../../tools/monitoring-kit/plan.mjs';

const dir=mkdtempSync(join(realpathSync(tmpdir()),'mily-e044-test-'));
const store=join(dir,'resources');
const target=process.argv[2];
const baseline=fileURLToPath(new URL('../../../docs/integration/examples/vite-ai.manifest.json',import.meta.url));
const checker=fileURLToPath(new URL('./candidate.mjs',import.meta.url));

try {
  const test=installTest(dir);
  function probe(token,environment='test') {
    const {approval}=openActivation(store,test.testKey);
    const db=new PlatformRegistry(join(store,'platform.sqlite'));
    try {return db.collectorPlan(token,{...scope,environment},approval);}
    finally {db.close();}
  }
  const before=probe(test.testToken);
  assert.equal(before.revision,'1.1.0');
  const peer=process.argv[3]==='--peer';
  const draft=peer?JSON.parse(readFileSync(0,'utf8')):prepare(before.plan_revision,baseline,target);
  const path=join(dir,'draft.json');
  function inspect(q) {
    writeFileSync(path,JSON.stringify(q),{mode:0o600});
    return spawnSync(process.execPath,[checker,target,before.plan_revision,path],{encoding:'utf8',timeout:10000});
  }
  const trial=inspect(draft);
  assert.equal(trial.status,0,trial.stderr);
  const result=JSON.parse(trial.stdout);
  assert.equal(result.requestDigest,hash(draft));
  assert.equal(result.proposedPlan,validateDraft(draft).plan);
  for(const patch of [{environment:'production'},{base_plan_revision:'1'.repeat(64)},
    {created_ms:Date.now()-86400001},{extra:true},{proposal:{...draft.proposal,samples:[]}}]) {
    const reject=inspect({...draft,...patch});
    assert.equal(reject.status,1);
    assert.equal(reject.stdout,'');
  }
  const next=test.change(before,target,false,draft);
  const after=probe(next.testToken);
  assert.equal(after.revision,'1.2.0');
  assert.equal(after.plan_revision,next.testPlan);
  assert.equal(after.plan_revision,result.proposedPlan);
  assert.equal(after.manifest_sha256,result.target);
  assert.equal(after.base_sha256,before.manifest_sha256);
  assert.throws(()=>probe(test.testToken),/unauthorized/);
  assert.throws(()=>probe(next.testToken,'production'),/scope_denied/);
  const renewal=test.change(after,target,true);
  assert.deepEqual(probe(renewal.testToken),after);
  assert.throws(()=>probe(next.testToken),/unauthorized/);
  console.log(JSON.stringify({offline:true,temporaryRegistry:true,scope:'vite-ai/test',
    change:'1.1.0 -> 1.2.0',renewal:'matched',oldIdentity:'rejected',crossScope:'rejected',
    invalidDraftsRejected:5,series:result.series,dailyPoints:result.dailyPoints,productionV2:false,reported:false,
    ...(peer?{before,review:next.review,after}:{})}));
} finally {
  rmSync(dir,{recursive:true,force:true});
}
