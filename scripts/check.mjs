import {readdirSync} from 'node:fs';
import {resolve,dirname,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {runNodeStages} from './lib/check-runner.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const args=process.argv.slice(2),testOnly=args.length===1&&args[0]==='--test-only';
if(args.length&&!testOnly)throw Error('Usage: check.mjs [--test-only]');
const require=createRequire(resolve(root,'package.json'));
const tsc=require.resolve('typescript/bin/tsc');
const tests=readdirSync(resolve(root,'tests'),{withFileTypes:true})
 .filter(entry=>entry.isFile()&&entry.name.endsWith('.test.mjs'))
 .map(entry=>resolve(root,'tests',entry.name)).sort();
if(!tests.length)throw Error('No test files found; refusing an empty check');

// Keep pnpm as the entry point; release this Node scheduler before running its children.
// node:test autoruns in each file's own process and sets a failure exit code.
// Serial direct execution keeps file isolation without a resident --test controller.
const stages=[
 ...(!testOnly?[{name:'typecheck',args:[tsc,'-p','tsconfig.build.json','--noEmit']}]:[]),
 {name:'build',args:[tsc,'-p','tsconfig.build.json']},
 ...tests.map(file=>({name:relative(root,file),args:[file]})),
 ...(!testOnly?[{name:'foundation',args:[resolve(root,'scripts/check-foundation.mjs')]}]:[]),
];
process.exitCode=runNodeStages(stages,{cwd:root});
