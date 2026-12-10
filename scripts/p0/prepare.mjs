import { execFileSync } from 'node:child_process';
import { mkdirSync, existsSync, readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { root, readJson } from '../lib/foundation.mjs';

const baseline = readJson('config/upstream-baseline.json');
const source = resolve(root, process.env.MILY_UPSTREAM_PATH || baseline.defaultCheckout);
const destination = resolve(root, '.local/p0/upstream');
execFileSync(process.execPath, [resolve(root, 'scripts/check-upstream.mjs')], { stdio: 'inherit' });
mkdirSync(resolve(root, '.local/p0'), { recursive: true });
if (!existsSync(destination)) {
  // Independent clone: no worktree metadata or hardlinks are written into the reference repository.
  execFileSync('git', ['clone', '--no-hardlinks', '--no-checkout', source, destination], { stdio: 'inherit' });
  execFileSync('git', ['-C', destination, 'checkout', '--detach', baseline.commit], { stdio: 'inherit' });
}
if (realpathSync(destination) === realpathSync(source)) throw new Error('Validation checkout must differ from reference');
const head = execFileSync('git', ['-C', destination, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (head !== baseline.commit) throw new Error('Existing validation checkout has another HEAD; no reset performed');
const tools = resolve(root, '.local/p0/toolchain');
mkdirSync(tools, { recursive: true });
for (const name of ['package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml']) {
  const origin = resolve(root, 'p0/toolchain', name);
  if (!existsSync(origin)) continue;
  const target = resolve(tools, name);
  if (existsSync(target)) {
    const same = name === 'package.json'
      ? JSON.stringify(JSON.parse(readFileSync(target))) === JSON.stringify(JSON.parse(readFileSync(origin)))
      : readFileSync(target,'utf8') === readFileSync(origin,'utf8');
    if (!same) throw new Error(`Existing ${name} differs; no overwrite performed`);
  } else writeFileSync(target, readFileSync(origin));
}
console.log('P0 independent checkout and toolchain manifest ready; install/build/runtime are separate checks.');
