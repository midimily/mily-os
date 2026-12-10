import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildEnvironment, runRecorded } from '../scripts/p0/process.mjs';

test('P0 build environment does not pass inherited provider credentials', () => {
  process.env.P0_SYNTHETIC_SECRET = 'synthetic-only';
  try { assert.equal(buildEnvironment(process.env.PATH).P0_SYNTHETIC_SECRET, undefined); }
  finally { delete process.env.P0_SYNTHETIC_SECRET; }
});

for (const scenario of ['failure', 'timeout', 'existing-evidence']) {
  test(`P0 command runner fails closed: ${scenario}`, async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'mily-p0-test-'));
    const log = join(cwd, 'test.log');
    try {
      if (scenario === 'existing-evidence') {
        await writeFile(log, 'original evidence');
        await assert.rejects(runRecorded({command:process.execPath,args:['-e','process.exit(0)'],cwd,log}), {code:'EEXIST'});
        assert.equal(await readFile(log,'utf8'), 'original evidence');
      } else {
        const args = ['-e', scenario === 'failure' ? 'console.error("synthetic failure"); process.exit(7)' : 'setInterval(() => {}, 1000)'];
        const result = await runRecorded({command:process.execPath,args,cwd,log,timeoutMs:scenario === 'timeout' ? 200 : 5000});
        assert.equal(result.passed, false);
        if (scenario === 'failure') { assert.equal(result.code,7); assert.match(await readFile(log,'utf8'),/synthetic failure/); }
        else assert.equal(result.timedOut,true);
      }
    } finally { await rm(cwd,{recursive:true,force:true}); }
  });
}
