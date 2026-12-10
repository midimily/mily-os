import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, symlinkSync, cpSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { root, readJson } from '../lib/foundation.mjs';
import { buildEnvironment, runRecorded } from './process.mjs';

const alpha = process.argv[2] === '--alpha';
const executor = process.argv[2] === '--executor';
const codemode = executor || process.argv[2] === '--codemode';
const logout = alpha || codemode || process.argv[2] === '--logout';
const access = logout || process.argv[2] === '--access';
if (process.argv.length > (access ? 3 : 2)) throw new Error('Usage: revocation-build.mjs [--access|--logout|--codemode|--executor]');
const kind = alpha ? 'alpha' : executor ? 'executor' : codemode ? 'codemode' : logout ? 'logout' : access ? 'access' : 'revocation';
const baseline = readJson('config/upstream-baseline.json').commit;
const source = resolve(root, '.local/p0/upstream');
const git = args => execFileSync('git', args, { encoding: 'utf8' }).trim();
if (git(['-C', source, 'rev-parse', 'HEAD']) !== baseline || git(['-C', source, 'status', '--porcelain'])) throw new Error('Expected clean pinned upstream');
const output = resolve(root, '.local/p0', `${kind}-build-${Date.now()}`);
const checkout = resolve(output, 'upstream');
mkdirSync(output, { recursive: true });
git(['clone', '--no-hardlinks', '--no-checkout', source, checkout]);
git(['-C', checkout, 'checkout', '--detach', baseline]);
// Reuse immutable installed dependencies; every generated source/output belongs to this new clone.
for (const directory of ['', ...readdirSync(resolve(source, 'packages')).map(name => `packages/${name}`)]) {
  if (existsSync(resolve(source, directory, 'node_modules'))) symlinkSync(resolve(source, directory, 'node_modules'), resolve(checkout, directory, 'node_modules'));
}
const patch = resolve(root, 'p0/upstream/session-revocation.patch');
git(['-C', checkout, 'apply', '--check', patch]);
git(['-C', checkout, 'apply', patch]);
for (const name of ['session-control', 'session-transport']) cpSync(resolve(root, `p0/upstream/${name}.ts`), resolve(checkout, `packages/workshop-backend/src/mily-${name}.ts`));
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
if (access) {
  const accessPatch = resolve(root, 'p0/upstream-access/closed-access.patch');
  git(['-C', checkout, 'apply', '--check', accessPatch]);
  git(['-C', checkout, 'apply', accessPatch]);
  cpSync(resolve(root, 'p0/upstream-access/access-policy.ts'), resolve(checkout, 'packages/workshop-backend/src/mily-access-policy.ts'));
  cpSync(resolve(root, 'p0/upstream-access/useAuth.access.test.tsx'), resolve(checkout, 'packages/workshop-frontend/src/useAuth.access.test.tsx'));
}
if (logout) {
  const patch = resolve(root, 'p0/upstream-logout/session-logout.patch');
  git(['-C', checkout, 'apply', '--check', patch]);
  git(['-C', checkout, 'apply', patch]);
  cpSync(resolve(root, 'p0/upstream-logout/session-logout.ts'), resolve(checkout, 'packages/workshop-backend/src/mily-session-logout.ts'));
  mkdirSync(resolve(checkout, 'packages/workshop-frontend/src/features/auth'), { recursive: true });
  for (const file of ['serverLogout.ts', 'LogoutStatus.tsx']) cpSync(resolve(root, 'p0/upstream-logout', file), resolve(checkout, 'packages/workshop-frontend/src/features/auth', file));
  cpSync(resolve(root, 'p0/upstream-logout/useAuth.logout.test.tsx'), resolve(checkout, 'packages/workshop-frontend/src/useAuth.logout.test.tsx'));
  cpSync(resolve(root, 'p0/upstream-logout/vitest.config.ts'), resolve(checkout, 'packages/workshop-frontend/vitest.mily.config.ts'));
}
if (codemode) {
  const patch = resolve(root,'p0/upstream-codemode/readonly-code-mode.patch');
  git(['-C',checkout,'apply','--check',patch]); git(['-C',checkout,'apply',patch]);
}
if (alpha) {
  const patch = resolve(root,'p0/upstream-alpha/identity-only.patch');
  git(['-C',checkout,'apply','--check',patch]); git(['-C',checkout,'apply',patch]);
  cpSync(resolve(root,'p0/upstream-alpha/identity.ts'),resolve(checkout,'packages/workshop-backend/src/mily-alpha-identity.ts'));
}
let executionHarnessSha256;
if (executor) {
  const patch = resolve(root,'p0/upstream-executor/process-executor.patch');
  git(['-C',checkout,'apply','--check',patch]); git(['-C',checkout,'apply',patch]);
  cpSync(resolve(root,'p0/upstream-executor/isolated-code.ts'),resolve(checkout,'packages/workshop-backend/src/mily-isolated-code.ts'));
  // Extract only the pinned upstream string literal; retain exact harness semantics and license.
  const original = readFileSync(resolve(source,'packages/workshop-backend/src/overseer.ts'),'utf8');
  const literal = original.match(/let CODE_MODE_HARNESS =\s*(`[^]*?`);\n/)[1];
  const harness = runInNewContext(literal,Object.create(null),{timeout:100});
  if(typeof harness!=='string')throw new Error('Invalid pinned harness');
  writeFileSync(resolve(output,'executor-harness.js'),harness);
  executionHarnessSha256=hash(resolve(output,'executor-harness.js'));
}
const patchHashes = Object.fromEntries(['p0/upstream', ...(access ? ['p0/upstream-access'] : []), ...(logout ? ['p0/upstream-logout'] : []), ...(codemode ? ['p0/upstream-codemode'] : []), ...(executor ? ['p0/upstream-executor'] : []), ...(alpha ? ['p0/upstream-alpha'] : [])].flatMap(directory =>
  readdirSync(resolve(root, directory)).sort().map(name => [`${directory}/${name}`, hash(resolve(root, directory, name))])));
const node = resolve(root, '.local/p0/toolchain/node_modules/node/bin/node');
const pnpm = resolve(root, '.local/p0/toolchain/node_modules/pnpm/bin/pnpm.cjs');
// pnpm 11 defaults to installing before exec when workspace paths change. Never let a
// scratch clone re-create shared dependency directories; the baseline was installed frozen.
const env = { ...buildEnvironment(`${dirname(node)}:${dirname(pnpm)}:${process.env.PATH}`), pnpm_config_verify_deps_before_run: 'warn', MILY_TEST_BASELINE: source };
const cwd = resolve(checkout, 'packages/workshop-backend');
const report = { baseline, patchHashes, steps: [], passed: false };
try {
  for (const [name, args] of [
    ['blueprints', ['scripts/build-bundled-blueprints.ts']],
    ['browser-runtime', ['scripts/build-browser-runtime.ts']],
    ['typecheck', [pnpm, 'exec', 'tsc', '--noEmit', '-p', 'tsconfig.json']],
    ['bundle', [pnpm, 'exec', 'wrangler', 'deploy', '--dry-run', '--outdir', resolve(output, 'bundle')]],
  ]) {
    console.log(`P0 ${kind} ${name}: ${output}/${name}.log`);
    const result = await runRecorded({ command: node, args, cwd, env, log: resolve(output, `${name}.log`) });
    report.steps.push({ name, ...result });
    if (!result.passed) throw new Error(`${name} failed; inspect local build log`);
  }
  if (access && !codemode && !alpha) {
    const frontend = resolve(checkout, 'packages/workshop-frontend');
    for (const [name, args] of [
      ['frontend-typecheck', [pnpm, 'exec', 'tsc', '--noEmit']],
      ['frontend-auth-tests', [pnpm, 'exec', 'vitest', 'run', ...(logout ? ['--config', 'vitest.mily.config.ts'] : []), 'src/useAuth.test.tsx', 'src/useAuth.access.test.tsx', ...(logout ? ['src/useAuth.logout.test.tsx', 'src/rootRoute.test.tsx', 'src/ConnectHandoffPage.test.tsx'] : [])]],
      ['frontend-bundle', ['--input-type=module', '-e', "process.env.NODE_ENV='production'; await (await import('vite')).build()"]],
    ]) {
      console.log(`P0 ${kind} ${name}: ${output}/${name}.log`);
      const result = await runRecorded({ command: node, args, cwd: frontend, env, log: resolve(output, `${name}.log`) });
      report.steps.push({ name, ...result });
      if (!result.passed) throw new Error(`${name} failed; inspect local build log`);
    }
  }
  report.passed = true;
  writeFileSync(resolve(root, `.local/p0/${kind}-build.json`), JSON.stringify({ baseline, output, checkout, patchHashes, ...(executor ? {executionHarnessSha256} : {}),
    ...(access ? { assets: (codemode || alpha) ? readJson('.local/p0/logout-build.json').assets : resolve(checkout, 'packages/workshop-frontend/dist') } : {}) }, null, 2) + '\n');
} catch (error) { report.error = error.message; process.exitCode = 1; }
finally { writeFileSync(resolve(output, 'result.json'), JSON.stringify(report, null, 2) + '\n'); }
console.log(`P0 ${kind} build: ${report.passed ? 'PASS' : 'FAIL'}`);
