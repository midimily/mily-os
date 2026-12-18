import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readJson} from '../scripts/lib/foundation.mjs';

const wire='docs/integration/wire/';
const time=1797469200000;
function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'preview-wire-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'input.json'),sample=readJson(wire+'application.json');
  const run=(at=time,status=0)=>{
    writeFileSync(file,JSON.stringify(sample));
    const r=spawnSync(process.execPath,['tools/monitoring-kit/cli.mjs','preview-application',
      wire+'application.plan.json',file,String(time),String(at)],{encoding:'utf8',timeout:6000});
    assert.equal(r.status,status,r.stderr);
    if(status) return JSON.parse(r.stderr.trim().split('\n').find(line=>line.startsWith('{')));
    assert(!r.stdout.includes(sample.stream_id));
    const output=JSON.parse(r.stdout);
    assert(output.valid&&output.offline&&output.simulated&&!output.reported&&!output.activated);
    assert.equal(output.productionHealth,'unknown');
    return output;
  };
  return {run,sample};
}
test('offline v1 application preview keeps partial evidence, expiry and failed results separate',t=>{
  const {run,sample}=setup(t);
  const initial=run();
  assert.equal(initial.coverage.fresh,5);
  assert.equal(initial.checks.find(c=>c.checkId==='ready').sourceReason,'not_configured');
  assert.equal(initial.checks.find(c=>c.checkId==='task-success').reason,'missing');
  assert.equal(run(time+180000).coverage.fresh,0);
  sample.values.ready={state:'fail',reason:'http_status'};
  sample.values.task.last_success_at=time;
  const failed=run();
  assert.equal(failed.coverage.fresh,7);
  assert.equal(failed.applicationHealth,'unavailable');
});
test('v1 application preview refuses mismatched plan and invalid clocks without creating evidence',t=>{
  const {run,sample}=setup(t);
  assert.equal(run(time-1,1).error,'invalid_preview_clock');
  sample.values.service.unit='other.service';
  assert.equal(run(time,1).error,'application_scope_mismatch');
  sample.values.service.unit='viteai-product.service';
  sample.values.task.task_key='other';
  assert.equal(run(time,1).error,'application_scope_mismatch');
});
