import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { platform, arch, release } from 'node:os';
import { root, readJson } from '../lib/foundation.mjs';
import { buildEnvironment, runRecorded } from './process.mjs';

if (process.argv.length > 2) throw new Error('Usage: pnpm p0:upstream');
const baseline = readJson('config/upstream-baseline.json');
const checkout = resolve(root, '.local/p0/upstream');
const node = resolve(root, '.local/p0/toolchain/node_modules/node/bin/node');
const pnpm = resolve(root, '.local/p0/toolchain/node_modules/pnpm/bin/pnpm.cjs');
if (!existsSync(node) || !existsSync(pnpm)) throw new Error('Run p0:prepare and install the isolated toolchain first');
const env = buildEnvironment(`${dirname(node)}:${dirname(pnpm)}:${process.env.PATH}`);
const git = args => execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8' }).trim();
if (git(['rev-parse','HEAD']) !== baseline.commit || git(['status','--porcelain'])) throw new Error('Validation checkout must match the clean pinned baseline; no reset performed');
const nodeVersion = execFileSync(node, ['--version'], { encoding:'utf8', env }).trim();
const pnpmVersion = execFileSync(node, [pnpm,'--version'], { cwd:checkout, encoding:'utf8', env }).trim();
if (nodeVersion !== 'v24.19.0' || pnpmVersion !== '11.17.0') throw new Error('P0 toolchain differs from upstream CI');
const directory = resolve(root, '.local/p0/evidence', `build-${Date.now()}`);
mkdirSync(directory, { recursive: true });
const report = { kind: 'upstream-build', baseline: baseline.commit, environment: { platform:platform(), arch:arch(), release:release(), nodeVersion,pnpmVersion }, steps:[], fullBuildPassed:false };
try {
  for (const [name,args] of [
    ['install',['install','--frozen-lockfile','--store-dir',resolve(root,'.local/p0/upstream-store')]],
    ['configs',['configs:check']],
    ['build',['build']],
  ]) {
    console.log(`P0 upstream ${name}: started; output in ${directory}/${name}.log`);
    const result = await runRecorded({command:node,args:[pnpm,...args],cwd:checkout,env,log:resolve(directory,`${name}.log`)});
    report.steps.push({name,...result});
    console.log(`${name}: ${result.passed ? 'PASS' : 'FAIL'} (exit ${result.code})`);
    if (!result.passed) { process.exitCode = 1; break; }
  }
  report.fullBuildPassed = report.steps.length === 3 && report.steps.every(s=>s.passed);
  report.finalCheckoutStatus = git(['status','--porcelain']);
  if (report.finalCheckoutStatus) { report.fullBuildPassed = false; process.exitCode = 1; }
} finally {
  writeFileSync(resolve(directory,'result.json'),JSON.stringify(report,null,2)+'\n');
  console.log(`Evidence: ${directory}/result.json; this does not prove standalone deployment.`);
}
