// Rebuild the web tier from source. Reuse only the pinned E030-B kernel, CLI,
// collector and storage contract. This local candidate carries no signing key.
import assert from 'node:assert/strict';
import {createHash,createPublicKey} from 'node:crypto';
import {copyFileSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname,join,relative,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {root,readJson} from '../../lib/foundation.mjs';
import {hash,verifyRelease,files} from '../../../p0/alpha/release.mjs';

const base=join(root,'artifacts/e030-overview/E030B/app');
const pin='02780cae90496a5dbdd60e9089ae4cea895dc2ab2afb86e848c17b26fe6abef4';
const sha=s=>createHash('sha256').update(s).digest('hex');
const checkout=readJson('.local/p0/alpha-build.json').checkout;
const backend=createRequire(join(checkout,'packages/workshop-backend/package.json'));
export const frontend=createRequire(join(checkout,'packages/workshop-frontend/package.json'));

// Kept outside the web bundle. Recovery is an offline operation.
export async function buildRecoveryTool(outfile) {
  const {build}=await import(pathToFileURL(backend.resolve('esbuild')));
  await build({absWorkingDir:root,entryPoints:['scripts/release/e033f/quarantine.mjs'],
    outfile,bundle:true,format:'esm',platform:'node',target:'node24'});
}

export async function buildApp(dir,pem,{labProductionKey,productionKey,account=false}={}) {
  if(productionKey){
    const issuer=createPublicKey(productionKey);
    assert(!labProductionKey&&issuer.asymmetricKeyType==='ed25519'&&!issuer.equals(createPublicKey(pem)));
    assert.equal(productionKey,issuer.export({type:'spki',format:'pem'}));
  }
  if(labProductionKey)assert.equal(createPublicKey(labProductionKey).asymmetricKeyType,'ed25519');
  assert.equal(createPublicKey(pem).asymmetricKeyType,'ed25519');
  assert.equal(pem,createPublicKey(pem).export({type:'spki',format:'pem'}));
  assert.equal(hash(join(base,'release.json')),pin);
  const old=verifyRelease(base);
  assert.equal(old.features.ai,false);
  const {build}=await import(pathToFileURL(backend.resolve('esbuild')));
  const opts={absWorkingDir:root,format:'esm',bundle:true,metafile:true,logLevel:'silent'};
  mkdirSync(dir,{mode:0o700});
  for(const [file,h] of Object.entries(old.files)) {
    if(['server.mjs','https-guard.mjs','app.js','index.html','style.css'].includes(file))continue;
    const target=join(dir,file);
    mkdirSync(dirname(target),{recursive:true});
    copyFileSync(join(base,file),target);
    assert.equal(hash(target),h);
  }
  // Keep the same capnp module list, storage contract, runtimes and CLI. Only the
  // private identity entrypoint is rebuilt from the pinned upstream checkout.
  if(account){
    const kernel=readJson('.local/p0/alpha-build.json');
    assert.equal(kernel.baseline,old.baseline);
    assert.equal(readJson(join(kernel.output,'result.json')).passed,true);
    assert.deepEqual(Object.keys(kernel.patchHashes).sort(),Object.keys(old.patchHashes).sort());
    for(const [file,h] of Object.entries(kernel.patchHashes)){
      assert.equal(hash(resolve(root,file)),h,file);
      if(file!=='p0/upstream-alpha/identity.ts')assert.equal(old.patchHashes[file],h,file);
    }
    for(const f of Object.keys(old.files).filter(f=>f.startsWith('bundle/')&&f!=='bundle/README.md')){
      const built=join(kernel.output,f);
      if(f==='bundle/server.js'){
        assert(readFileSync(built,'utf8').includes('/password-check'));
        copyFileSync(built,join(dir,f));
      }else assert.equal(hash(built),old.files[f],f);
    }
    old.patchHashes=kernel.patchHashes;
  }
  const server=await build({...opts,entryPoints:[labProductionKey?'scripts/release/e039/loopback.mjs':'p0/platform/server.mjs'],platform:'node',target:'node24',
    outfile:join(dir,'server.mjs'),alias:{jose:backend.resolve('jose')},
    define:{MILY_OPERATOR_PUBLIC_KEY:JSON.stringify(pem),
      ...(productionKey?{MILY_PRODUCTION_PUBLIC_KEY:JSON.stringify(productionKey)}:{}),
      ...(labProductionKey?{MILY_LAB_PUBLIC_KEY:JSON.stringify(labProductionKey)}:{})}});
  const browser=await build({...opts,entryPoints:['p0/alpha/app.js'],platform:'browser',target:'es2022',
    outfile:join(dir,'app.js'),alias:{'p0-password':join(checkout,'packages/workshop-frontend/src/passwordHash.ts')}});
  const inputs=Object.keys({...server.metafile.inputs,...browser.metafile.inputs});
  assert(inputs.includes('deploy/e033f/https-guard.mjs')&&inputs.includes('p0/platform/edge.mjs'));
  assert(!inputs.some(f=>/^p0\/(analysis\/|platform\/(http|pilot|notifications)\.mjs)/.test(f)));
  for(const file of ['index.html','style.css']) {
    inputs.push('p0/alpha/'+file);
    copyFileSync(join(root,'p0/alpha',file),join(dir,file));
  }
  const sourceHashes={},dependencies=[];
  for(const f of [...inputs,'scripts/release/e033f/build.mjs'].sort()){
    const digest=hash(resolve(root,f));
    if(f.startsWith('.local/')||f.includes('node_modules/')) dependencies.push(digest);
    else {
      assert(!f.startsWith('..')&&!f.startsWith('/'));
      sourceHashes[f]=digest;
    }
  }
  const inventory=Object.fromEntries(files(dir).sort().map(f=>[relative(dir,f),hash(f)]));
  const buildId='alpha-e033f-'+sha(JSON.stringify(inventory)).slice(0,24);
  const release={...old,buildId,sourceHashes,files:inventory,webBuild:{baseManifest:pin,...(account?{passwordChange:1}:{}),operatorKey:sha(pem),
    dependencies:sha(JSON.stringify(dependencies.sort())),environment:labProductionKey?'e039-loopback':productionKey?'dual':'test',
    ...(productionKey?{productionOperatorKey:sha(productionKey)}:{})}};
  writeFileSync(join(dir,'release.json'),JSON.stringify(release,null,2)+'\n',{flag:'wx'});
  return verifyRelease(dir);
}
