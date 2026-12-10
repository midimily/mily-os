import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { root, readJson } from '../lib/foundation.mjs';
import { buildEnvironment, runRecorded } from './process.mjs';

const checkout = resolve(root, '.local/p0/upstream');
const baseline = readJson('config/upstream-baseline.json').commit;
const git = args => execFileSync('git', ['-C',checkout,...args],{encoding:'utf8'}).trim();
if (git(['rev-parse','HEAD']) !== baseline || git(['status','--porcelain'])) throw new Error('Expected clean pinned upstream clone');
const node = resolve(root,'.local/p0/toolchain/node_modules/node/bin/node');
const pnpm = resolve(root,'.local/p0/toolchain/node_modules/pnpm/bin/pnpm.cjs');
const env = buildEnvironment(`${dirname(node)}:${dirname(pnpm)}:${process.env.PATH}`);
const output = resolve(root,'.local/p0',`workshop-build-${Date.now()}`);
mkdirSync(output,{recursive:true});
const result = await runRecorded({command:node,args:[pnpm,'exec','wrangler','deploy','--dry-run','--outdir',resolve(output,'bundle')],
  cwd:resolve(checkout,'packages/workshop-backend'),env,log:resolve(output,'build.log')});
writeFileSync(resolve(output,'result.json'),JSON.stringify({baseline,...result},null,2)+'\n');
if (!result.passed) process.exitCode=1;
else writeFileSync(resolve(root,'.local/p0/workshop-build.json'),JSON.stringify({baseline,output},null,2)+'\n');
console.log(`Workshop bundle: ${result.passed ? 'PASS' : 'FAIL'}; ${output}`);
