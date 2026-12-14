import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,cpSync,existsSync} from 'node:fs';
import {resolve,relative} from 'node:path';
import {execFileSync,spawn} from 'node:child_process';
import {generateKeyPairSync,sign,createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const json=p=>JSON.parse(readFileSync(p)),hash=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
const report={kind:'hybrid-source-build',environment:{platform:process.platform,arch:process.arch,os:readFileSync('/etc/os-release','utf8'),network:'none',systemdPID1:false,execution:'QEMU amd64 in isolated arm64 VM'},tests:[],passed:false};
const run=(cmd,args)=>execFileSync(cmd,args,{cwd:'/lab',encoding:'utf8',timeout:900000,maxBuffer:8*1024*1024});
async function test(name,fn){const start=Date.now();await fn();report.tests.push({name,status:'passed',durationMs:Date.now()-start});console.log('PASS '+name)}
try{
 process.umask(0o077);cpSync('/input/source','/lab/source',{recursive:true});
 const source='/lab/source',publicKey='/input/sdk-public.pem';
 await test('outer-signature-and-safe-extraction-before-sdk-runtime',()=>run('python3',[source+'/deploy/source/sdk.py','prepare',source+'/config/platform-build-lock.json',publicKey,'/lab/sdk','--archive','/input/sdk.tar.gz']));
 const sdk='/lab/sdk/extracted/mily-platform-sdk',node=sdk+'/runtime/bin/node';
 await test('no-upstream-or-history-clean-offline-source-build',()=>{
  assert.equal(existsSync(source+'/.local'),false);assert.equal(existsSync(source+'/node_modules'),false);assert.equal(existsSync('/lab/cloudflare-os'),false);
  let log;try{log=run(source+'/deploy/source/build.sh',[sdk,publicKey,'/lab/output'])}
  catch(error){writeFileSync('/lab/build.log',String(error.stdout??'')+'\n'+String(error.stderr??''));throw error}
  writeFileSync('/lab/build.log',log);
  assert.ok(log.includes('# fail 0'));assert.ok(log.includes('"signed":false'));
 });
 const candidate='/lab/output/mily-os-platform',app=json(candidate+'/app/release.json'),sdkManifest=json(sdk+'/sdk.json');
 await test('storage-contract-equals-e021-and-runtime-is-pinned',()=>{
  assert.equal(app.compatibility.storageContract,json('/input/expectations.json').storageContract);
  assert.equal(run(node,['--version']).trim(),'v24.19.0');assert.equal(run(sdk+'/builder/node22/bin/node',['--version']).trim(),'v22.22.3');
 });
 await test('node-browser-password-modules-preserve-upstream-vector',async()=>{
  const a=await import(pathToFileURL(sdk+'/kernel/password-node.mjs')),b=await import(pathToFileURL(sdk+'/kernel/password-browser.mjs'));
  const bytes=Buffer.from(await a.hashPassword('sdk_vector','synthetic-e022-password')).toString('hex');
  assert.equal(bytes,Buffer.from(await b.hashPassword('sdk_vector','synthetic-e022-password')).toString('hex'));
  assert.equal(bytes,json('/input/expectations.json').passwordHash);
 });
 await test('application-source-change-builds-different-output-with-same-sdk',()=>{
  const p=source+'/p0/alpha/app.js';writeFileSync(p,readFileSync(p,'utf8')+'\nwindow.__milyBuildVariant=1;\n');
  run(node,[source+'/scripts/p0/alpha-build.mjs','--sdk',sdk,'--key',publicKey,'--out','/lab/variant']);
  assert.notEqual(hash('/lab/variant/app.js'),hash(candidate+'/app/app.js'));
 });
 const pair=generateKeyPairSync('ed25519'),localKey='/lab/local-key.pem';writeFileSync(localKey,pair.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
 await test('unsigned-candidate-refused-then-sealed-with-separate-local-key',()=>{
  assert.throws(()=>run(candidate+'/install.sh',['/lab/unsigned-install',publicKey]));assert.equal(existsSync('/lab/unsigned-install'),false);
  run(node,[source+'/deploy/source/seal.mjs',candidate,localKey,'/lab/sealed']);
 });
 const input='/lab/input';mkdirSync(input);cpSync('/lab/sealed.public.pem',input+'/public.pem');
 const sealed='/lab/sealed';run('python3',[source+'/scripts/release/archive.py','/lab','sealed',input+'/package.tar.gz']);writeFileSync(input+'/package.tar.gz.sig',sign(null,readFileSync(input+'/package.tar.gz'),pair.privateKey));
 const kit=json(sealed+'/kit.json');writeFileSync(input+'/test-input.json',JSON.stringify({releaseId:kit.releaseId,basename:'sealed',archiveSha256:hash(input+'/package.tar.gz')}));
 for(const name of ['candidate','incompatible']){
  mkdirSync(input+'/'+name);const m={...kit,releaseId:kit.releaseId+'-'+name};if(name==='incompatible')m.queueSchema++;
  writeFileSync(input+'/'+name+'/kit.json',JSON.stringify(m,null,2)+'\n');
  const sums=readFileSync(sealed+'/SHA256SUMS','utf8').split('\n').map(l=>l.endsWith('  kit.json')?hash(input+'/'+name+'/kit.json')+'  kit.json':l).join('\n');
  writeFileSync(input+'/'+name+'/SHA256SUMS',sums);writeFileSync(input+'/'+name+'/SHA256SUMS.sig',sign(null,Buffer.from(sums),pair.privateKey));
 }
 // The established installation suite expects to extract into /lab/sealed.
 const {renameSync}=await import('node:fs');renameSync(sealed,'/lab/sealed-before-test');
 await test('source-built-package-passes-real-installation-login-and-rollback',()=>{
  const log=run(node,[source+'/scripts/release/test-kit-suite.mjs','platform',input]);writeFileSync('/lab/installation.log',log);
  const result=json('/lab/result.json');assert.equal(result.passed,true);report.installation=result;
 });
 report.passed=true;
}catch(e){report.error=String(e.message).slice(-6000);process.exitCode=1}
finally{writeFileSync('/lab/hybrid-result.json',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report))}
