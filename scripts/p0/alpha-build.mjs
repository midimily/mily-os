import {resolve,relative} from 'node:path';
import {mkdirSync,cpSync,writeFileSync,readFileSync,readdirSync,mkdtempSync,existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {createHash,createPublicKey} from 'node:crypto';
import {root,readJson} from '../lib/foundation.mjs';
import {PROFILE,FEATURES,files,hash} from '../../p0/alpha/release.mjs';
import {verifySDK,checkSDKSource,storageContract} from '../../deploy/source/sdk.mjs';
const args=process.argv.slice(2);
let testKey;
const invitation=args[0]==='--beta-invite';
if(invitation||args[0]==='--beta-test'){
 if(args.length!==2)throw Error('Expected a test verification public key');
 const pem=readFileSync(resolve(args[1]),'utf8');
 if(!pem.startsWith('-----BEGIN PUBLIC KEY-----')||createPublicKey(pem).asymmetricKeyType!=='ed25519')
   throw Error('Expected Ed25519 public key');
 testKey=createPublicKey(pem).export({type:'spki',format:'pem'});
 args.length=0;
}
if(args.length && (args.length!==6 || args[0]!=='--sdk' || args[2]!=='--key' || args[4]!=='--out'))throw Error('Usage: alpha-build.mjs [--sdk directory --key public-key --out new-directory]');
const sdk=args.length?resolve(args[1]):null;
const sdkManifest=sdk?verifySDK(sdk,resolve(args[3]),readJson('config/platform-build-lock.json')):null;
if(sdkManifest)checkSDKSource(root,sdkManifest);
const kernel=sdk?{...sdkManifest,output:resolve(sdk,'kernel')}:readJson('.local/p0/alpha-build.json');
for(const [p,h] of Object.entries(kernel.patchHashes))if(hash(resolve(root,p))!==h)throw new Error('Rebuild changed kernel sources first');
const directory=sdk?resolve(args[5]):mkdtempSync(resolve(root,testKey?'.local/p0/beta-test-':'.local/p0/alpha-release-'));
if(sdk){if(existsSync(directory))throw Error('Output exists');mkdirSync(directory,{recursive:true,mode:0o700});process.env.ESBUILD_BINARY_PATH=resolve(sdk,'builder/esbuild/bin/esbuild');}
const backend=sdk?null:createRequire(resolve(kernel.checkout,'packages/workshop-backend/package.json'));
const dependency=name=>sdk?resolve(sdk,name==='esbuild'?'builder/esbuild/lib/main.js':'builder/jose.mjs'):backend.resolve(name);
const password=platform=>sdk?resolve(sdk,'kernel/password-'+platform+'.mjs'):resolve(kernel.checkout,'packages/workshop-frontend/src/passwordHash.ts');
const {build}=await import(pathToFileURL(dependency('esbuild')));
for(const name of ['server','kernel','cli']){
 const betaServer=testKey&&name==='server';
 await build({entryPoints:[resolve(root,betaServer?'p0/beta/server.mjs':`p0/alpha/${name}.mjs`)],outfile:resolve(directory,name+'.mjs'),bundle:true,platform:'node',format:'esm',target:'node24',alias:{jose:dependency('jose')},
   ...(betaServer?{define:{MILY_BETA_TEST_PUBLIC_KEY:JSON.stringify(testKey)}}:{})});
}
await build({entryPoints:[resolve(root,testKey?'p0/beta/app.js':'p0/alpha/app.js')],outfile:resolve(directory,'app.js'),bundle:true,platform:'browser',format:'esm',target:'es2022',alias:{'p0-password':password('browser')}});
await build({entryPoints:[password('node')],outfile:resolve(directory,'password.mjs'),bundle:true,platform:'node',format:'esm',target:'node24'});
await build({entryPoints:[resolve(root,'p0/collector/cli.mjs')],outfile:resolve(directory,'collector.mjs'),bundle:true,format:'esm',platform:'node',target:'node24'});
cpSync(resolve(root,'p0/alpha/index.html'),resolve(directory,'index.html'));cpSync(resolve(root,'p0/alpha/style.css'),resolve(directory,'style.css'));cpSync(sdk?resolve(sdk,'kernel/UPSTREAM-LICENSE'):resolve(kernel.checkout,'LICENSE'),resolve(directory,'UPSTREAM-LICENSE'));
cpSync(resolve(kernel.output,'bundle'),resolve(directory,'bundle'),{recursive:true,filter:p=>!p.endsWith('.map')});cpSync(resolve(root,'p0/storage'),resolve(directory,'storage'),{recursive:true});
const q=JSON.stringify;
const modules=readdirSync(resolve(directory,'bundle')).filter(n=>/\.(js|txt|wasm)$/.test(n)).sort((a,b)=>a==='server.js'?-1:b==='server.js'?1:a.localeCompare(b)).map(n=>`(name=${q(n)},${n.endsWith('.js')?'esModule':n.endsWith('.txt')?'text':'wasm'}=embed ${q('$RELEASE/bundle/'+n)})`);
const classes=['UserDurableObject','OverseerDurableObject','AdminSettings','PendingLogin','UserDirectoryDurableObject','AdminAuditDurableObject'];
const wrapped=(name,scope,type)=>`(name=${q(name)},wrapped=(moduleName="mily:storage",entrypoint=${q(type)},innerBindings=[(name="STORE",durableObjectNamespace=(className="Store",serviceName="storage")),(name="SCOPE",text=${q(scope)})]))`;
const cfg=`using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
 extensions=[(modules=[(name="mily:storage",internal=true,esModule=embed "$RELEASE/storage/bindings.js"),(name="mily:storage-core",internal=true,esModule=embed "$RELEASE/storage/core.js")])],
 services=[(name="workshop",worker=(modules=[${modules}],compatibilityDate="2026-09-04",compatibilityFlags=["nodejs_compat","allow_irrevocable_stub_storage","global_fetch_strictly_public"],
 durableObjectNamespaces=[${classes.map(n=>`(className=${q(n)},uniqueKey=${q('mily-alpha-'+n+'-v1')},enableSql=true)`)}],durableObjectStorage=(localDisk="state"),globalOutbound="deny",
 bindings=[${wrapped('BLUEPRINTS','blueprints','kv')},${wrapped('AVATARS','avatars','kv')},${wrapped('BLUEPRINT_CONTENT','blueprint-content','r2')},(name="MILY_ALPHA_KEY",text=embed "$INSTANCE/alpha-key.txt"),(name="MILY_REVOCATION_KEY",text=embed "$INSTANCE/revocation-key.txt"),(name="WORKSHOP_ENVIRONMENT",text="production"),(name="CF_VERSION_METADATA",json="{\\"id\\":\\"mily-alpha-dev\\"}")])),
 (name="storage",worker=(modules=[(name="store.js",esModule=embed "$RELEASE/storage/store.js"),(name="core.js",esModule=embed "$RELEASE/storage/core.js")],compatibilityDate="2026-09-04",globalOutbound="deny",durableObjectNamespaces=[(className="Store",uniqueKey="mily-alpha-bindings-v1",enableSql=true)],durableObjectStorage=(localDisk="state"))),
 (name="state",disk=(path="$INSTANCE/state",writable=true)),(name="deny",network=(allow=[]))],
 sockets=[(name="http",address="127.0.0.1:8788",http=(),service=(name="workshop",entrypoint="MilyAlphaIdentity"))]);\n`;
writeFileSync(resolve(directory,'workshop.capnp'),cfg);writeFileSync(resolve(directory,'bootstrap.capnp'),cfg.replace('entrypoint="MilyAlphaIdentity"','entrypoint="MilyAlphaProvisioner"'));
const contract=createHash('sha256');if(!sdk)for(const p of [...files(resolve(kernel.checkout,'packages/workshop-backend/src/storage-schema')),resolve(kernel.checkout,'packages/workshop-backend/src/user.ts'),resolve(root,'p0/identity/store.mjs'),resolve(root,'p0/identity/monitoring-store.mjs'),resolve(root,'p0/collector/receiver.mjs')].sort())contract.update(readFileSync(p));contract.update(classes.join('|'));
const sourceHashes=Object.fromEntries(['p0/alpha','p0/collector','p0/upstream-alpha','p0/identity','packages/monitoring-domain/src','packages/monitoring-contracts/src'].flatMap(p=>files(resolve(root,p))).concat([resolve(root,'scripts/p0/alpha-build.mjs'),resolve(root,'scripts/p0/revocation-build.mjs'),resolve(root,'p0/browser/policy.mjs'),resolve(root,'p0/platform/self-check.mjs'),resolve(root,'scripts/p0/alpha-check.mjs'),resolve(root,'scripts/p0/lab-runner.mjs')]).map(p=>[relative(root,p),hash(p)]));
const manifest={format:1,targetVersion:'0.1.0-alpha.1',buildId:'alpha-dev-'+Date.now(),profile:PROFILE,baseline:kernel.baseline,compatibility:{identity:5,monitoring:1,receiver:2,storageContract:sdk?storageContract(root,sdk,sdkManifest,classes):contract.digest('hex')},features:FEATURES,runtime:{node:'24.19.0',workerd:'2026-11-23'},sourceHashes,patchHashes:kernel.patchHashes,files:Object.fromEntries(files(directory).map(p=>[relative(directory,p),hash(p)]))};
mkdirSync(resolve(root,'.local/p0'),{recursive:true});
if(testKey){
 manifest.buildId='beta-test-'+Date.now();
 manifest.betaTest={publicKey:testKey,multi:1,intake:1,console:1,renewal:1};
 // A local test database must never be selected for an Alpha upgrade or vice versa.
 // A receiver that predates operator holds must not take over a paused instance.
 manifest.compatibility.storageContract=createHash('sha256').update(manifest.compatibility.storageContract).update('beta-multi-v1/intake-1/console-1/renewal-1').update(testKey).digest('hex');
 for(const folder of ['p0/beta','p0/platform','tools/monitoring-kit'])for(const path of files(resolve(root,folder)))sourceHashes[relative(root,path)]=hash(path);
 const html=resolve(directory,'index.html');
 writeFileSync(html,readFileSync(html,'utf8').replaceAll('米立 AI','mily-os').replace('>ALPHA<','>本地测试<')
   .replace('<button id="diagnostics"','<button id="developer" type="button" hidden>开发者接入</button><button id="intake" type="button" hidden>产品接入管理</button><button id="diagnostics"')
   .replace('<div id="dashboard"','<section id="developer-panel" hidden aria-label="邀请试接"></section><section id="intake-panel" hidden aria-label="产品接入管理"></section><div id="dashboard"'));
 const css=resolve(directory,'style.css');
 writeFileSync(css,readFileSync(css,'utf8')+'\n'+readFileSync(resolve(root,'p0/beta/developer.css'),'utf8')+'\n'+readFileSync(resolve(root,'p0/beta/intake.css'),'utf8'));
 if(invitation){
   const {agentArchive}=await import('../beta/kit.mjs');
   const {version}=await import('../../tools/beta-kit/sdk.mjs');
   const archive=resolve(directory,'agent.zip');
   writeFileSync(archive,agentArchive(),{flag:'wx'});
   const sha=hash(archive);
   manifest.files['agent.zip']=sha;
   manifest.buildId='beta-invite-'+Date.now();
   manifest.invitation={version,agentSha256:sha};
   for(const file of [...files(resolve(root,'tools/beta-kit')),resolve(root,'scripts/beta/kit.mjs')])
     sourceHashes[relative(root,file)]=hash(file);
   const intro=readFileSync(resolve(root,'p0/beta/welcome.html'),'utf8').replaceAll('$VERSION',version).replaceAll('$DIGEST',sha);
   writeFileSync(html,readFileSync(html,'utf8').replace('>本地测试<','>邀请 Beta<')
     .replace('本地开发构建，尚未生成发布版本','邀请 Beta · '+version+' · 仅限 test / staging')
     .replace('<button id="change-password"', '<button type="button" data-agent>智能体开发包</button><button id="change-password"')
     .replace('<form id="login-form"',intro+'<form id="login-form"'));
   writeFileSync(css,readFileSync(css,'utf8')+'\n'+readFileSync(resolve(root,'p0/beta/welcome.css'),'utf8'));
 }
 manifest.files['style.css']=hash(css);
 manifest.sourceHashes['tools/beta-kit/verify.mjs']=hash(resolve(root,'tools/beta-kit/verify.mjs'));
 manifest.files['index.html']=hash(html);
}
writeFileSync(resolve(directory,'release.json'),JSON.stringify(manifest,null,2)+'\n');
if(!testKey)writeFileSync(resolve(root,'.local/p0/alpha-release.json'),JSON.stringify({directory,...manifest},null,2)+'\n');
console.log(JSON.stringify({directory,buildId:manifest.buildId,files:Object.keys(manifest.files).length}));
