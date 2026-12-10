import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { root, readJson } from './lib/foundation.mjs';

const baseline = readJson('config/upstream-baseline.json');
const checkout = resolve(root, process.env.MILY_UPSTREAM_PATH || baseline.defaultCheckout);
const git = args => execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
try {
  const errors = [];
  if (git(['rev-parse', 'HEAD']) !== baseline.commit) errors.push('HEAD differs from the recorded baseline');
  if (git(['status','--porcelain','--untracked-files=normal'])) errors.push('Reference checkout has uncommitted changes');
  for (const file of baseline.files) {
    const actual = createHash('sha256').update(readFileSync(resolve(checkout, file.path))).digest('hex');
    if (actual !== file.sha256) errors.push(`Hash mismatch: ${file.path}`);
  }
  if (errors.length) throw new Error(errors.join('\n'));
  console.log(`PASS: ${baseline.commit}, ${baseline.files.length} files, clean checkout; runtime not tested.`);
} catch (error) {
  console.error(`Upstream baseline check failed: ${error.message}`);
  console.error('Set MILY_UPSTREAM_PATH to an existing reference checkout; this command never clones or changes it.');
  process.exitCode = 1;
}
