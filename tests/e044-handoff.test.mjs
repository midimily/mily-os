import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';

test('E044 scopes the handoff, separates the lifetime of E042 from historical samples and gates both archives',()=>{
  const r=spawnSync('python3',['-I','-B','scripts/release/e044/test_handoff.py'],{encoding:'utf8',timeout:20000});
  assert.equal(r.status,0,r.stderr);
  assert.match(r.stderr,/Ran [1-9]\d* tests/);
  assert.match(r.stderr,/\nOK\s*$/);
});

test('E044 checks scoped E031 archives independently from the journal and dates committed arrival gaps',()=>{
  const r=spawnSync('python3',['-I','-B','scripts/release/e044/test_archives.py'],{encoding:'utf8',timeout:20000});
  assert.equal(r.status,0,r.stderr);
  assert.match(r.stderr,/Ran [1-9]\d* tests/);
  assert.match(r.stderr,/\nOK\s*$/);
});

test('E044 owner review rejects a different test plan, scope, first-batch budget and confirmation',()=>{
  const r=spawnSync('python3',['-I','-B','scripts/release/e044/test_exchange.py'],{encoding:'utf8',timeout:20000});
  assert.equal(r.status,0,r.stderr);
  assert.match(r.stderr,/Ran [1-9]\d* tests/);
  assert.match(r.stderr,/\nOK\s*$/);
});
