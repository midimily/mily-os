import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('E025 handles systemd readiness, admission, backup, cutover and failure recovery', () => {
  const path = fileURLToPath(new URL('../scripts/release/e025/test-operations.py', import.meta.url));
  const p = spawnSync('python3', ['-I', '-B', path], {encoding: 'utf8', timeout: 30000});
  assert.ifError(p.error);
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.stderr, /Ran [1-9]\d* tests/);
  assert.match(p.stderr, /\bOK\b/);
});
