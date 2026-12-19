// Build one signed platform update. Ship neither private key nor a live installation.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,createPrivateKey,createPublicKey,sign,verify} from 'node:crypto';
import {chmodSync,lstatSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join,dirname,relative,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {root,readJson} from '../../lib/foundation.mjs';
import {releaseMetadata,stampPage} from '../web-version.mjs';
import {buildApp} from '../e033f/build.mjs';
import {hash,files,verifyRelease} from '../../../p0/alpha/release.mjs';
import {regular,privateFile} from '../../../deploy/test-kit/policy.mjs';
import {createProposal} from '../../../tools/monitoring-kit/exchange.mjs';
import {manifest,pin} from '../../../deploy/e034/policy.mjs';

process.chdir(root);
process.umask(0o077);
const sha=x=>createHash('sha256').update(x).digest('hex');
const json=x=>JSON.stringify(x,null,2)+'\n';
const bytes=p=>readFileSync(regular(resolve(p)));
const out=resolve(process.argv[2]??'artifacts/e042-platform'),dir=join(out,'E042');
const key=createPrivateKey(bytes(privateFile(resolve('.local/release-signing/test-ed25519-private.pem'))));
const pub=createPublicKey(key);
assert.equal(sha(pub.export({type:'spki',format:'der'})),'37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160');
const publicPem=pub.export({type:'spki',format:'pem'});
const base=resolve('artifacts/e030-overview/E030B'),sums=bytes(base+'/SHA256SUMS');
assert.equal(sha(sums),'e94fee5c37e429ed5dcc675082327b98a4538139092658ed54a7942cd2d6c574');
assert(verify(null,sums,pub,bytes(base+'/SHA256SUMS.sig')));
for(const line of sums.toString().trimEnd().split('\n')){
  const [h,file]=line.split('  ');
  assert.equal(sha(bytes(join(base,file))),h,file);
}
const previous=resolve('artifacts/e038-platform/E038');
const priorSums=bytes(join(previous,'SHA256SUMS'));
assert.equal(sha(priorSums),'77434d3e86169a1920b5302e4314907396894fa25f2713c53d74fdac733f7037');
assert(verify(null,priorSums,pub,bytes(join(previous,'SHA256SUMS.sig'))));
for(const line of priorSums.toString().trimEnd().split('\n')){
  const [digest,name]=line.split('  ');
  assert.equal(sha(bytes(join(previous,name))),digest,name);
}
const prior=readJson('artifacts/e038-platform/E038/index.json');
assert.equal(prior.releaseId,'e038-d7ab1f6d10314276799f3974');
assert.equal(prior.manifest,manifest);
assert.equal(prior.plan,pin);
const home=resolve('.local/e034-owner'),ownerFile=join(home,'owner.pem');
const st=lstatSync(home);
assert(realpathSync(home)===home&&st.isDirectory()&&st.uid===process.getuid()&&!(st.mode&0o077));
assert(lstatSync(ownerFile).nlink===1&&lstatSync(ownerFile).uid===process.getuid());
const owner=createPublicKey(createPrivateKey(bytes(privateFile(ownerFile)))).export({type:'spki',format:'pem'});
assert.notEqual(owner,publicPem);
assert.equal(sha(owner),prior.operatorKey);
const proposal=createProposal('test','-',resolve('docs/integration/examples/vite-ai.manifest.json'));
assert.equal(proposal.manifest_sha256,manifest);
mkdirSync(out);
mkdirSync(dir);
const put=(path,data)=>writeFileSync(path,data,{flag:'wx'});
function signed(path){
  const data=bytes(path),sig=sign(null,data,key);
  assert(verify(null,data,pub,sig));
  put(path+'.sig',sig);
}
const app=join(dir,'app'),release=await buildApp(app,owner);
release.webBuild.usageProjection=1;
release.buildId=release.buildId.replace('alpha-e033f-','alpha-e042-');
const old=verifyRelease(previous+'/app');
assert.deepEqual(release.compatibility,old.compatibility);
for(const [file,h] of Object.entries(old.files)){
  if(!['server.mjs','app.js','index.html','style.css'].includes(file))assert.equal(release.files[file],h,file);
}
const backend=createRequire(join(readJson('.local/p0/alpha-build.json').checkout,'packages/workshop-backend/package.json'));
const {build}=await import(pathToFileURL(backend.resolve('esbuild')));
const opts={absWorkingDir:root,bundle:true,format:'esm',platform:'node'};
await build({...opts,entryPoints:['deploy/e042/cold-cli.mjs'],target:'node24',outfile:join(dir,'cold.mjs')});
await build({...opts,entryPoints:['deploy/e034/control.mjs'],target:'node24',outfile:join(dir,'control.mjs'),
  define:{MILY_OPERATOR_PUBLIC_KEY:JSON.stringify(owner),MILY_TEST_PROPOSAL:JSON.stringify(proposal)}});
await build({...opts,entryPoints:['scripts/release/e034/issue.mjs'],target:'node22',outfile:join(out,'issue.mjs')});
for(const [name,source] of Object.entries({'core.py':base+'/upgrade.py','instance.py':base+'/instance.py',
  'inspect.py':base+'/inspect.py','upgrade.py':'deploy/e034/upgrade.py','worker.py':'deploy/e034/worker.py'}))
  put(join(dir,name),bytes(source));
for(const name of ['usage.py','mily-ai-usage.timer','mily-ai-usage.service'])
  put(join(dir,name),bytes('deploy/e041/'+name));
put(join(dir,'test-signing-public.pem'),publicPem);
const archive='mily-os-platform_0.1.0-alpha.1-test.e042_debian12_amd64.tar.gz';
const inputs={version:'0.1.0-alpha.1-test.e042',role:'platform',from:prior.releaseId,buildId:release.buildId,
  baseInventory:prior.baseInventory,origin:prior.origin,template:sha(json(release)),
  operatorKey:sha(owner),manifest,plan:pin,environment:'test',arch:'amd64',debian:'12',
  tooling:Object.fromEntries(files(dir).sort().filter(f=>dirname(f)===dir).map(f=>[relative(dir,f),hash(f)])),
  builder:hash('scripts/release/e034/build.mjs'),footer:hash('scripts/release/web-version.mjs'),productionReady:false,capacityValidated:false};
const metadata=releaseMetadata(inputs),{releaseId}=metadata;
const page=join(app,'index.html');
writeFileSync(page,stampPage(bytes(page).toString(),metadata));
release.files['index.html']=hash(page);
release.platformRelease=metadata;
writeFileSync(join(app,'release.json'),json(release));
assert.deepEqual(verifyRelease(app).platformRelease,metadata);
const identity={...inputs,...metadata,application:hash(join(app,'release.json'))};
put(join(dir,'index.json'),json(identity));
const checks=files(dir).sort().map(f=>hash(f)+'  '+relative(dir,f)+'\n').join('');
put(join(dir,'SHA256SUMS'),checks);
signed(join(dir,'SHA256SUMS'));
for(const file of files(dir)){
  assert(!bytes(file).includes('PRIVATE KEY-----'));
  chmodSync(file,0o644);
  for(let p=dirname(file);p!==out;p=dirname(p))chmodSync(p,0o755);
}
execFileSync('python3',['-I','-B','scripts/release/archive.py',out,'E042',join(out,archive)]);
signed(join(out,archive));
put(join(out,'test-signing-public.pem'),publicPem);
put(join(out,'field.py'),bytes('scripts/release/e034/field.py'));
put(join(out,'field.sh'),bytes('scripts/release/e029/field.sh'));
put(join(out,'hosts.json'),json({B:'64.176.43.239'}));
// Only the two changed R3 inputs travel with the Mac kit. No runtime or private ledger.
const trial=resolve('artifacts/e041a-trial-541eed5a9235/e041a-trial.tar.gz');
assert.equal(hash(trial),'541eed5a9235cd8408efb8299afba29da9c1ea16dfae857195dc88dea222df09');
const extract=f=>execFileSync('tar',['-xOf',trial,f]);
const sumsR3=extract('FILES.sha256'),cost=extract('p0/analysis/cost.mjs');
assert.deepEqual(cost,bytes('p0/analysis/cost.mjs'));
assert.equal(sha(cost),'58a390a3aa6109dccb09e0613b0644fdb99d12eff79b6b591b9868ba2630295c');
put(join(out,'limit.py'),bytes('scripts/release/e041/remote.py'));
put(join(out,'patch.json'),json([Buffer.from(json({manifest:sha(sumsR3)})).toString('base64'),
  sumsR3.toString('base64'),cost.toString('base64')]));
const operator=Object.fromEntries(['issue.mjs','field.py','field.sh','hosts.json','limit.py','patch.json'].map(f=>[f,hash(join(out,f))]));
const index={...identity,archive,sha256:hash(join(out,archive)),inventory:sha(checks),operator};
put(join(out,'release-index.json'),json(index));
signed(join(out,'release-index.json'));
execFileSync('bash',[join(out,'field.sh'),'verify'],{stdio:'inherit'});
console.log(JSON.stringify({releaseId,buildId:release.buildId,archive,sha256:index.sha256,activated:false}));
