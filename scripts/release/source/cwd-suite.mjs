// Run only in the dedicated offline Debian amd64 test container.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,cpSync,chmodSync,existsSync} from 'node:fs';
import {execFileSync,spawnSync} from 'node:child_process';
const report={kind:'e022-inaccessible-cwd-regression',tests:[],passed:false};
const source='/lab/source',sdk='/lab/sdk/extracted/mily-platform-sdk',key='/input/sdk-public.pem';
const run=(command,args)=>execFileSync(command,args,{cwd:'/lab',encoding:'utf8',timeout:900000,maxBuffer:8*1024*1024});
async function test(name,fn){const start=Date.now();await fn();report.tests.push({name,status:'passed',durationMs:Date.now()-start});console.log('PASS '+name)}
function inheritedCwd(command,args,fix=false){
 const cwd='/lab/private-caller-'+report.tests.length;mkdirSync(cwd,{mode:0o700});
 // Enter while accessible, revoke search permission, then exec without chdir.
 // This models sudo preserving an administrator's private working directory.
 try{return spawnSync('python3',['-c',
  'import os,sys\nos.chdir(sys.argv[1]);os.chmod(sys.argv[1],0)\nif sys.argv[2]=="fix":os.chdir("/lab")\nos.execv(sys.argv[3],sys.argv[3:])',
  cwd,fix?'fix':'original',command,...args],{cwd:'/lab',encoding:'utf8',timeout:900000,maxBuffer:8*1024*1024});
 }finally{chmodSync(cwd,0o700)}
}
try{
 process.umask(0o077);assert.notEqual(process.getuid(),0);
 cpSync('/input/fixed-source',source,{recursive:true});
 run('python3',[source+'/deploy/source/sdk.py','prepare',source+'/config/platform-build-lock.json',key,'/lab/sdk','--archive','/input/sdk.tar.gz']);
 const node=sdk+'/runtime/bin/node';
 writeFileSync('/lab/esbuild-probe.mjs',`process.env.ESBUILD_BINARY_PATH=${JSON.stringify(sdk+'/builder/esbuild/bin/esbuild')};\nconst {build}=await import(${JSON.stringify(sdk+'/builder/esbuild/lib/main.js')});\nawait build({stdin:{contents:'export const result = 42;'},write:false});\nconsole.log('esbuild-ok');\n`);
 await test('executable-sdk-reproduces-eacces-with-inaccessible-caller-cwd',()=>{
  assert.equal(run(sdk+'/builder/esbuild/bin/esbuild',['--version']).trim(),'0.28.2');
  const result=inheritedCwd(node,['/lab/esbuild-probe.mjs']);
  assert.notEqual(result.status,0);assert.match(result.stderr,/spawn .*esbuild EACCES/);
  writeFileSync('/lab/expected-cwd-error.log',result.stderr);
 });
 await test('changing-cwd-restores-same-sdk-without-permission-changes',()=>{
  const result=inheritedCwd(node,['/lab/esbuild-probe.mjs'],true);
  assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/esbuild-ok/);
 });
 await test('fixed-build-sh-completes-from-inaccessible-inherited-cwd',()=>{
  const result=inheritedCwd(source+'/deploy/source/build.sh',[sdk,key,'/lab/output']);
  writeFileSync('/lab/cwd-build.log',result.stdout+'\n'+result.stderr);
  assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/# fail 0/);
  assert.match(result.stdout,/"signed":false/);
  const kit=JSON.parse(readFileSync('/lab/output/mily-os-platform/kit.json'));
  assert.equal(kit.role,'platform');assert.equal(kit.trust,'local-build');
  assert.ok(existsSync('/lab/output/mily-os-platform/tools/collector-config.mjs'));
  report.releaseId=kit.releaseId;
 });
 report.passed=true;
}catch(e){report.error=String(e.message).slice(-6000);process.exitCode=1}
finally{writeFileSync('/lab/cwd-result.json',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report))}
