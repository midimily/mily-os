// B-only application update. Reuse the exact E025 runtime, kernel, credential handling and TLS gate.
import {createHash,createPrivateKey,createPublicKey,sign,verify} from 'node:crypto';
import {chmodSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,relative,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {regular,privateFile} from '../../../deploy/test-kit/policy.mjs';
import {verifyRelease,read,hash,files} from '../../../p0/alpha/release.mjs';
import {applicationInputs,assertSourceHashes} from '../prebuilt/inputs.mjs';
import {guardedServer} from '../e025/build.mjs';

const root=fileURLToPath(new URL('../../../',import.meta.url));
process.chdir(root);
process.umask(0o077);
assert.equal(process.argv.length,3,'Supply a new output directory');
const out=resolve(process.argv[2]), dir=resolve(out,'E030B');
const base=resolve('artifacts/e025-direct/E025');
const bytes=p=>readFileSync(regular(resolve(p)));
const sha=v=>createHash('sha256').update(v).digest('hex');
const json=v=>JSON.stringify(v,null,2)+'\n';
const sorted=o=>Object.fromEntries(Object.entries(o).sort(([a],[b])=>a<b?-1:a>b?1:0));
const key=createPrivateKey(readFileSync(privateFile(resolve('.local/release-signing/test-ed25519-private.pem'))));
const pub=createPublicKey(key);
assert.equal(sha(pub.export({type:'spki',format:'der'})),'37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160');
const pem=pub.export({type:'spki',format:'pem'});
function write(file,content) {
  assert(!content.includes('-----BEGIN PRIVATE KEY-----'));
  mkdirSync(dirname(file),{recursive:true});
  writeFileSync(file,content,{flag:'wx'});
  if(file.startsWith(dir+'/')) {
    chmodSync(file,0o644);
    for(let d=dirname(file);d!==out;d=dirname(d))chmodSync(d,0o755);
  }
}
function signed(file) {
  const payload=bytes(file),sig=sign(null,payload,key);
  assert(verify(null,payload,pub,sig));
  write(file+'.sig',sig);
}

const oldSums=bytes(base+'/SHA256SUMS');
assert.equal(sha(oldSums),'d82e8271148524a2d5c4ca9f63534b80bcd832a4f750e9e7807ea22b1bc4dc09');
assert(verify(null,oldSums,pub,bytes(base+'/SHA256SUMS.sig')));
for(const line of oldSums.toString().trimEnd().split('\n')){
  const [h,file]=line.split('  ');
  assert.equal(hash(regular(resolve(base,file))),h,file);
}
const previous=read(base+'/release-index.json');
const old=verifyRelease(base+'/app');
const run=read('.local/p0/alpha-run.json').directory;
const report=read(run+'/result.json'),source=run+'/release';
const candidate=verifyRelease(source);
assert.equal(candidate.buildId,report.buildId);
assert(report.passed && report.tests.length===40 && report.tests.every(t=>t.status==='passed') &&
  report.tests.filter(t=>t.name.startsWith('chrome-overview-')).length===4,'Run pnpm p0:alpha --browser');
assert.deepEqual(candidate.sourceHashes,applicationInputs(root));
assertSourceHashes(root,candidate.patchHashes);
for (const name of ['baseline','runtime','compatibility','patchHashes','features','profile'])
  assert.deepEqual(candidate[name],old[name],name);
assert.equal(candidate.features.ai,false);
assert.equal(hash('deploy/e025/https-guard.mjs'),old.files['https-guard.mjs']);
const replace=['app.js','index.html','server.mjs','style.css'];
for(const [file,h] of Object.entries(candidate.files)){
  if(!replace.includes(file) && file!=='password.mjs')assert.equal(old.files[file],h,file);
}
mkdirSync(out);
const hashes={};
for(const file of Object.keys(old.files)){
  let content=bytes((replace.includes(file)?source:base+'/app')+'/'+file);
  assert.equal(sha(content),replace.includes(file)?candidate.files[file]:old.files[file]);
  if(file==='server.mjs')content=Buffer.from(guardedServer(content.toString()));
  hashes[file]=sha(content);
  write(resolve(dir,'app',file),content);
}
const buildId='alpha-e030b-'+sha(json(sorted(hashes))).slice(0,24);
const manifest={...candidate,buildId,files:sorted(hashes),sourceHashes:{...candidate.sourceHashes,
  'deploy/e025/https-guard.mjs':old.files['https-guard.mjs']}};
write(dir+'/app/release.json',json(manifest));
verifyRelease(dir+'/app');
const tools={'upgrade.py':'deploy/e030b/upgrade.py','instance.py':'deploy/e029/instance.py',
  'inspect.py':'deploy/e030b/inspect.py'};
for(const [name,path] of Object.entries(tools))write(dir+'/'+name,bytes(path));
write(dir+'/test-signing-public.pem',pem);
const identity={version:'0.1.0-alpha.1-test.e030b',role:'platform',from:previous.releaseId,buildId,
  application:hash(dir+'/app/release.json'),baseInventory:sha(oldSums),origin:previous.origin,
  operators:Object.fromEntries(Object.keys(tools).map(n=>[n,hash(dir+'/'+n)])),
  builder:hash('scripts/release/e030b/build.mjs'),arch:'amd64',debian:'12',productionReady:false,capacityValidated:false};
const releaseId='e030b-'+sha(json(identity)).slice(0,24);
write(dir+'/index.json',json({...identity,releaseId}));
const sums=files(dir).sort().map(f=>hash(f)+'  '+relative(dir,f)+'\n').join('');
write(dir+'/SHA256SUMS',sums);
signed(dir+'/SHA256SUMS');
const archive='mily-os-platform_0.1.0-alpha.1-test.e030b_debian12_amd64.tar.gz';
execFileSync('python3',['-I','-B','scripts/release/archive.py',out,'E030B',out+'/'+archive]);
signed(out+'/'+archive);
write(out+'/test-signing-public.pem',pem);
for(const [file,input] of Object.entries({'field.py':'scripts/release/e030b/field.py',
  'field.sh':'scripts/release/e029/field.sh','hosts.json':'artifacts/e029-vps/hosts.json'}))write(out+'/'+file,bytes(input));
const operator=Object.fromEntries(['field.py','field.sh','hosts.json'].map(file=>[file,hash(out+'/'+file)]));
const index={...identity,releaseId,archive,sha256:hash(out+'/'+archive),inventory:sha(sums),operator};
write(out+'/release-index.json',json(index));
signed(out+'/release-index.json');
execFileSync('bash',[out+'/field.sh','verify'],{stdio:'inherit'});
console.log(JSON.stringify({releaseId,buildId,archive,sha256:index.sha256,activated:false}));
