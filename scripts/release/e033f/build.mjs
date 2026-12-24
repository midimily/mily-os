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

export async function buildApp(dir,pem,{labProductionKey,productionKey,account=false,shared=false}={}) {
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
  const cert=shared?readFileSync(join(root,'.local/beta-invite/tls-cert.pem'),'utf8'):null;
  if(shared){
    assert(productionKey&&account&&!labProductionKey);
    assert.equal(sha(new (await import('node:crypto')).X509Certificate(cert).raw),
      '2321960499b161f8292fed10081c1f020c736b5367c6a42fa50c5b7e406efe7d');
  }
  const server=await build({...opts,entryPoints:[labProductionKey?'scripts/release/e039/loopback.mjs':'p0/platform/server.mjs'],platform:'node',target:'node24',
    outfile:join(dir,'server.mjs'),alias:{jose:backend.resolve('jose')},
    define:{MILY_OPERATOR_PUBLIC_KEY:JSON.stringify(pem),
      ...(shared?{MILY_INVITATION_CA:JSON.stringify(cert)}:{}),
      ...(productionKey?{MILY_PRODUCTION_PUBLIC_KEY:JSON.stringify(productionKey)}:{}),
      ...(labProductionKey?{MILY_LAB_PUBLIC_KEY:JSON.stringify(labProductionKey)}:{})}});
  const browser=await build({...opts,entryPoints:[shared?'p0/beta/app.js':'p0/alpha/app.js'],platform:'browser',target:'es2022',
    outfile:join(dir,'app.js'),alias:{'p0-password':join(checkout,'packages/workshop-frontend/src/passwordHash.ts')}});
  const inputs=Object.keys({...server.metafile.inputs,...browser.metafile.inputs});
  assert(inputs.includes('deploy/e033f/https-guard.mjs')&&inputs.includes('p0/platform/edge.mjs'));
  assert(!inputs.some(f=>/^p0\/(analysis\/|platform\/(http|pilot|notifications)\.mjs)/.test(f)));
  for(const file of ['index.html','style.css']) {
    inputs.push('p0/alpha/'+file);
    copyFileSync(join(root,'p0/alpha',file),join(dir,file));
  }
  if(shared){
    const beta=readJson('.local/beta-invite/stage/app/release.json');
    assert.equal(beta.buildId,'beta-invite-1798028054276');
    assert.equal(beta.files['agent.zip'],beta.invitation.agentSha256);
    const file=name=>{inputs.push('p0/beta/'+name);return readFileSync(join(root,'p0/beta',name),'utf8');};
    const html=join(dir,'index.html'),css=join(dir,'style.css');
    const welcome=file('welcome.html').replaceAll('$VERSION',beta.invitation.version)
      .replaceAll('$DIGEST',beta.files['agent.zip']).replace('id="welcome"','id="welcome" data-shared hidden');
    writeFileSync(html,readFileSync(html,'utf8').replace('>ALPHA<','>统一登录<')
      .replace('<button id="change-password"', '<button type="button" id="agent-kit" data-agent hidden>智能体开发包</button><button id="change-password"')
      .replace('<form id="login-form"',welcome+'<form id="login-form"')
      .replace('登录监控平台</h2>','登录监控平台</h2><p class="caption">支持原平台账号与邀请 Beta 账号</p>')
      .replace('<button id="diagnostics"','<button id="developer" type="button" hidden>开发者接入</button><button id="intake" type="button" hidden>产品接入管理</button><button id="diagnostics"')
      .replace('<div id="dashboard"','<section id="developer-panel" hidden aria-label="邀请试接"></section><section id="intake-panel" hidden aria-label="产品接入管理"></section><div id="dashboard"'));
    writeFileSync(css,[readFileSync(css,'utf8'),file('developer.css'),file('intake.css'),file('welcome.css')].join('\n'));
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
