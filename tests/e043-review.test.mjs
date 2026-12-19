import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';

test('E043 release, monthly reconciliation, continuity and independent cold receipt regressions',()=>{
  const run=spawnSync('python3',['-I','-B','scripts/release/e043/test_accept.py'],{encoding:'utf8',timeout:20000});
  assert.equal(run.status,0,run.stderr);
  assert.match(run.stderr,/Ran [1-9]\d* tests/);
  assert.match(run.stderr,/\nOK\s*$/);
});
