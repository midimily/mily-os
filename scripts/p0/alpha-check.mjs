import {resolve} from 'node:path';
import {mkdtempSync,cpSync,readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {root,readJson} from '../lib/foundation.mjs';
import {runLab} from './lab-runner.mjs';
import {verifyRelease,hash} from '../../p0/alpha/release.mjs';
const mode=process.argv[2]??'--local';if(!['--local','--docker','--browser'].includes(mode))throw new Error('Expected --local, --docker or --browser');
const source=readJson('.local/p0/alpha-release.json').directory;const manifest=verifyRelease(source);
for(const [p,h] of Object.entries(manifest.sourceHashes))if(hash(resolve(root,p))!==h)throw new Error('Rebuild changed alpha sources');
const directory=mkdtempSync(resolve(root,'.local/p0/alpha-run-'));cpSync(source,resolve(directory,'release'),{recursive:true});
const backend=createRequire(resolve(root,'.local/p0/upstream/packages/workshop-backend/package.json')),{build}=await import(pathToFileURL(backend.resolve('esbuild')));
await build({entryPoints:[resolve(root,'p0/alpha/check.mjs')],outfile:resolve(directory,'check.mjs'),bundle:true,format:'esm',platform:'node',target:'node24',alias:{jose:backend.resolve('jose')}});
if(mode==='--browser') {
 const frontend=createRequire(resolve(root,'.local/p0/upstream/packages/workshop-frontend/package.json'));
 await build({entryPoints:[resolve(root,'p0/alpha/browser-checks.mjs')],outfile:resolve(directory,'browser-checks.mjs'),bundle:true,format:'esm',platform:'node',target:'node24',plugins:[{name:'playwright',setup(b){b.onResolve({filter:/^playwright$/},()=>({path:frontend.resolve('playwright'),external:true}))}}]});
}
writeFileSync(resolve(directory,'manifest.json'),JSON.stringify({release:manifest,checkSource:hash(resolve(root,'p0/alpha/check.mjs')),compiledCheck:hash(resolve(directory,'check.mjs'))},null,2)+'\n');
writeFileSync(resolve(root,'.local/p0/alpha-run.json'),JSON.stringify({directory})+'\n');
await runLab({directory,baseline:manifest.baseline,mode:mode==='--browser'?'--local':mode,kind:mode==='--browser'?'alpha-browser':'alpha',expectedTests:mode==='--browser'?40:30,dockerIgnoreSource:'p0/alpha/.dockerignore'});
