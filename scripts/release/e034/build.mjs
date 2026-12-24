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
const fix=process.argv[2]==='--e052';
const shared=fix||process.argv[2]==='--e051';
const dashboard=shared||process.argv[2]==='--e050';
const schedule=dashboard||process.argv[2]==='--e049';
const account=schedule||process.argv[2]==='--e048';
const finalKit=account||process.argv[2]==='--e047';
const dual=finalKit||process.argv[2]==='--e045';
const edition=fix?'E052':shared?'E051':dashboard?'E050':schedule?'E049':account?'E048':finalKit?'E047':dual?'E045':'E042',tag=edition.toLowerCase();
const out=resolve(process.argv[dual?3:2]??'artifacts/'+tag+'-platform'),dir=join(out,edition);
function operatorSource(file){
  const raw=bytes(file);
  if(!dual)return raw;
  const marker='DUAL=False  # fixed by signed build';
  assert.equal(raw.toString().split(marker).length,2);
  const text=raw.toString().replace(marker,'DUAL=True');
  if(!finalKit)return text;
  const combined='COMBINED=False  # fixed by signed build';
  assert.equal(text.split(combined).length,2);
  const both=text.replace(combined,'COMBINED=True');
  if(!account)return both;
  const password='ACCOUNT=False  # fixed by signed build';
  assert.equal(both.split(password).length,2);
  const upgraded=both.replace(password,'ACCOUNT=True');
  if(!schedule)return upgraded;
  const cycle='SCHEDULE=False  # fixed by signed build';
  assert.equal(upgraded.split(cycle).length,2);
  const scheduled=upgraded.replace(cycle,'SCHEDULE=True');
  if(!dashboard)return scheduled;
  const ui='DASHBOARD=False  # fixed by signed build';
  assert.equal(scheduled.split(ui).length,2);
  const page=scheduled.replace(ui,'DASHBOARD=True');
  if(!shared)return page;
  const login='SHARED=False  # fixed by signed build';
  assert.equal(page.split(login).length,2);
  const entry=page.replace(login,'SHARED=True');
  if(!fix)return entry;
  const markerFix='REALM_FIX=False  # fixed by signed build';
  assert.equal(entry.split(markerFix).length,2);
  return entry.replace(markerFix,'REALM_FIX=True');
}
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
const previous=resolve(fix?'artifacts/e051-platform/E051':shared?'artifacts/e050-platform/E050':dashboard?'artifacts/e049-platform/E049':schedule?'artifacts/e048-platform/E048':account?'artifacts/e047-platform/E047':finalKit?'artifacts/e045-platform/E045':dual?'artifacts/e042-platform/E042':'artifacts/e038-platform/E038');
const priorSums=bytes(join(previous,'SHA256SUMS'));
assert.equal(sha(priorSums),fix?'cdf62c23b85c77362e6093771a955022fa1a1916727258730cdf3f6e7f5dec77':shared?'bf2d476c181aa7eb9e3bd359e998507fa3e00f713f24b5f473a4e7e475f624cf':dashboard?'009ed1c2cef845712c6b464760c5cb836e86e1648bdafed79dd6dbfe4fa79707':schedule?'b40a41cc7f1ab4449ceb2fcbba61b6ad5c71ab498bf8c9b2cedecb1a7da0847b':account?'3ae41e206b4d60a06df615fb28917879ba99a865f8b34d0f315b78b2827a48ee':finalKit?'0857cf4824fa8575df62c6de44bd0459981348d3fab9493d6c7f46faf58e9d7f':dual?'0814b9fdcf6124075767b3944c479fabaa8c8090791d1ebf3fb8e5d88b4865ab':'77434d3e86169a1920b5302e4314907396894fa25f2713c53d74fdac733f7037');
assert(verify(null,priorSums,pub,bytes(join(previous,'SHA256SUMS.sig'))));
for(const line of priorSums.toString().trimEnd().split('\n')){
  const [digest,name]=line.split('  ');
  assert.equal(sha(bytes(join(previous,name))),digest,name);
}
const prior=readJson(join(previous,'index.json'));
assert.equal(prior.releaseId,fix?'e051-38d5cdee57a6f7c53ecb15e8':shared?'e050-c6ef1ebff0667346cead9d03':dashboard?'e049-8991974bfd505950d7657794':schedule?'e048-fe5c42ec7f1aa9ae3a5bf0b8':account?'e047-08cae2ee82922ed28e1018b5':finalKit?'e045-df40dd6ab274bb70ce35dc7b':dual?'e042-90577ec204895ece92b71553':'e038-d7ab1f6d10314276799f3974');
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
const productionKey=dual?(await import('../e045/peer.mjs')).readCandidate(owner).toString():undefined;
if(finalKit){
  assert.equal(sha(productionKey),prior.productionOperatorKey);
  assert.equal(hash('docs/integration/e039/manifest.json'),prior.productionManifest);
  assert.equal(prior.productionDefault,'off');
}
const app=join(dir,'app'),release=await buildApp(app,owner,{productionKey,account,shared});
release.webBuild.usageProjection=1;
if(schedule)release.webBuild.scheduledAnalysis=1;
release.buildId=release.buildId.replace('alpha-e033f-','alpha-'+tag+'-');
const old=verifyRelease(previous+'/app');
assert.deepEqual(release.compatibility,old.compatibility);
for(const [file,h] of Object.entries(old.files)){
  if(account&&!schedule&&file==='bundle/server.js')continue;
  if(!['app.js','index.html','style.css'].includes(file)&&(fix||(dashboard&&!shared)||file!=='server.mjs'))assert.equal(release.files[file],h,file);
}
const backend=createRequire(join(readJson('.local/p0/alpha-build.json').checkout,'packages/workshop-backend/package.json'));
const {build}=await import(pathToFileURL(backend.resolve('esbuild')));
const opts={absWorkingDir:root,bundle:true,format:'esm',platform:'node'};
if(schedule){
  await build({...opts,entryPoints:['deploy/e049/cycle-worker.mjs'],target:'node24',outfile:join(dir,'cycle.mjs')});
  for(const name of ['manage.py','mily-ai-cycle.timer','mily-ai-cycle.service'])
    put(join(dir,name),bytes('deploy/e049/'+name));
}
if(dashboard){
  // Reuse the running analysis worker. Read only the separate robot registry on upgrade.
  for(const name of ['cycle.mjs','mily-ai-cycle.timer','mily-ai-cycle.service'])
    assert.equal(hash(join(dir,name)),hash(join(previous,name)),name);
  const bot=resolve('artifacts/e049-bot'),inventory=bytes(join(bot,'SHA256SUMS'));
  assert.equal(sha(inventory),'8f82356e42b7f48a433af3aed164d9b262619f4359928c089adad35852f97925');
  assert(verify(null,inventory,pub,bytes(join(bot,'SHA256SUMS.sig'))));
  const cli=bytes(join(bot,'bot-cli.mjs'));
  assert(inventory.toString().split('\n').includes(sha(cli)+'  bot-cli.mjs'));
  put(join(dir,'bot-cli.mjs'),cli);
}
await build({...opts,entryPoints:['deploy/e042/cold-cli.mjs'],target:'node24',outfile:join(dir,'cold.mjs')});
await build({...opts,entryPoints:['deploy/e034/control.mjs'],target:'node24',outfile:join(dir,'control.mjs'),
  define:{MILY_OPERATOR_PUBLIC_KEY:JSON.stringify(owner),MILY_TEST_PROPOSAL:JSON.stringify(proposal)}});
await build({...opts,entryPoints:['scripts/release/e034/issue.mjs'],target:'node22',outfile:join(out,'issue.mjs')});
if(dual){
  const pilot=createProposal('production','-',resolve('docs/integration/e039/manifest.json'));
  const define={MILY_OPERATOR_PUBLIC_KEY:JSON.stringify(owner),MILY_PRODUCTION_PUBLIC_KEY:JSON.stringify(productionKey),
    MILY_PRODUCTION_PROPOSAL:JSON.stringify(pilot)};
  await build({...opts,entryPoints:['deploy/e045/control.mjs'],target:'node24',outfile:join(dir,'pilot.mjs'),define});
  await build({...opts,entryPoints:['scripts/release/e045/owner.mjs'],target:'node22',outfile:join(out,'owner.mjs'),
    define:finalKit?{...define,MILY_RENEW_ONLY:'true'}:define});
  if(finalKit)await build({...opts,entryPoints:['scripts/release/e045/owner.mjs'],target:'node22',outfile:join(out,'window.mjs'),
    define:{...define,MILY_FIRST_WINDOW:'true'}});
}
for(const [name,source] of Object.entries({'core.py':base+'/upgrade.py','instance.py':base+'/instance.py',
  'inspect.py':base+'/inspect.py','upgrade.py':'deploy/e034/upgrade.py','worker.py':'deploy/e034/worker.py'}))
  put(join(dir,name),name==='upgrade.py'?operatorSource(source):bytes(source));
for(const name of ['usage.py','mily-ai-usage.timer','mily-ai-usage.service'])
  put(join(dir,name),bytes('deploy/e041/'+name));
put(join(dir,'test-signing-public.pem'),publicPem);
const archive='mily-os-platform_0.1.0-alpha.1-test.'+tag+'_debian12_amd64.tar.gz';
const inputs={version:'0.1.0-alpha.1-test.'+tag,role:'platform',from:prior.releaseId,buildId:release.buildId,
  ...(dual?{productionOperatorKey:sha(productionKey),productionDefault:'off',productionManifest:hash('docs/integration/e039/manifest.json')} : {}),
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
execFileSync('python3',['-I','-B','scripts/release/archive.py',out,edition,join(out,archive)]);
signed(join(out,archive));
put(join(out,'test-signing-public.pem'),publicPem);
put(join(out,'field.py'),operatorSource('scripts/release/e034/field.py'));
put(join(out,'field.sh'),bytes('scripts/release/e029/field.sh'));
put(join(out,'hosts.json'),json({B:'64.176.43.239'}));
// Only the two changed R3 inputs travel with the Mac kit. No runtime or private ledger.
const trial=resolve('artifacts/e041a-trial-541eed5a9235/e041a-trial.tar.gz');
assert.equal(hash(trial),'541eed5a9235cd8408efb8299afba29da9c1ea16dfae857195dc88dea222df09');
const extract=f=>execFileSync('tar',['-xOf',trial,f]);
const sumsR3=extract('FILES.sha256'),cost=extract('p0/analysis/cost.mjs');
// Keep the archived E041 operator patch pinned independently of the scheduled worker.
assert.equal(sha(cost),'58a390a3aa6109dccb09e0613b0644fdb99d12eff79b6b591b9868ba2630295c');
put(join(out,'limit.py'),bytes('scripts/release/e041/remote.py'));
put(join(out,'patch.json'),json([Buffer.from(json({manifest:sha(sumsR3)})).toString('base64'),
  sumsR3.toString('base64'),cost.toString('base64')]));
const operator=Object.fromEntries(['issue.mjs','field.py','field.sh','hosts.json','limit.py','patch.json',...(dual?['owner.mjs']:[]),...(finalKit?['window.mjs']:[])].map(f=>[f,hash(join(out,f))]));
const index={...identity,archive,sha256:hash(join(out,archive)),inventory:sha(checks),operator};
put(join(out,'release-index.json'),json(index));
signed(join(out,'release-index.json'));
execFileSync('bash',[join(out,'field.sh'),'verify'],{stdio:'inherit'});
console.log(JSON.stringify({releaseId,buildId:release.buildId,archive,sha256:index.sha256,activated:false}));
