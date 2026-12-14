import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,existsSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {runNodeStages} from '../scripts/lib/check-runner.mjs';

function workspace(t){
 const cwd=realpathSync(mkdtempSync(resolve(tmpdir(),'mily-check-runner-')));
 t.after(()=>rmSync(cwd,{recursive:true,force:true}));return cwd;
}
const stage=(name,code)=>({name,args:['--input-type=module','-e',code]});
test('check runner completes children in order without a shell',t=>{
 const cwd=workspace(t);
 const stages=['first','second'].map(name=>stage(name,`import {appendFileSync} from 'node:fs';appendFileSync('order',${JSON.stringify(name+'\n')});`));
 assert.equal(runNodeStages(stages,{cwd,stdio:'ignore',announce:false}),0);
 assert.equal(readFileSync(resolve(cwd,'order'),'utf8'),'first\nsecond\n');
});
test('check runner preserves nonzero exit and never starts later checks',t=>{
 const cwd=workspace(t);
 const result=runNodeStages([
  stage('failing check','process.exit(17)'),
  stage('must not run',"import {writeFileSync} from 'node:fs';writeFileSync('unexpected','started');"),
 ],{cwd,stdio:'ignore',announce:false});
 assert.equal(result,17);assert.equal(existsSync(resolve(cwd,'unexpected')),false);
});
test('check runner reports terminated or unspawnable children as failure',t=>{
 const cwd=workspace(t);
 assert.equal(runNodeStages([stage('terminated',"process.kill(process.pid,'SIGTERM')")],{cwd,stdio:'ignore',announce:false}),143);
 assert.equal(runNodeStages([stage('missing runtime','')],{cwd,node:resolve(cwd,'missing-node'),stdio:'ignore',announce:false}),1);
});

function replacementRun(stages,cwd,options={}){
 const moduleUrl=new URL('../scripts/lib/check-runner.mjs',import.meta.url).href;
 const code=`import {writeFileSync} from 'node:fs';import {runNodeStages} from ${JSON.stringify(moduleUrl)};
 writeFileSync('scheduler-pid',String(process.pid));
 process.exitCode=runNodeStages(${JSON.stringify(stages)},${JSON.stringify({cwd,...options})});`;
 // This subprocess models a CLI invocation even when this test itself uses --test.
 const env={...process.env};delete env.NODE_TEST_CONTEXT;
 return spawnSync(process.execPath,['--input-type=module','-e',code],{cwd,env,encoding:'utf8'});
}
test('check process replacement preserves order and releases the scheduler PID',t=>{
 const cwd=workspace(t),stages=['first','second'].map(name=>stage(name,`import {appendFileSync,writeFileSync} from 'node:fs';appendFileSync('order',${JSON.stringify(name+'\n')});writeFileSync('last-pid',String(process.pid));`));
 const result=replacementRun(stages,cwd);
 assert.equal(result.status,0,result.stderr);assert.equal(readFileSync(resolve(cwd,'order'),'utf8'),'first\nsecond\n');
 const samePid=readFileSync(resolve(cwd,'scheduler-pid'),'utf8')===readFileSync(resolve(cwd,'last-pid'),'utf8');
 assert.equal(samePid,process.platform!=='win32'&&typeof process.execve==='function');
});
test('replacement stages stop after nonzero exit, signal, or missing runtime',t=>{
 const cwd=workspace(t),later=stage('must not run',"import {writeFileSync} from 'node:fs';writeFileSync('unexpected','started');");
 assert.equal(replacementRun([stage('failing','process.exit(17)'),later],cwd).status,17);
 assert.equal(replacementRun([stage('terminated',"process.kill(process.pid,'SIGTERM')"),later],cwd).status,143);
 const missing=replacementRun([stage('missing',''),later],cwd,{node:resolve(cwd,'missing-node')});
 assert.notEqual(missing.status,0);assert.equal(existsSync(resolve(cwd,'unexpected')),false);
});
test('replacement keeps shell metacharacters literal in names and arguments',t=>{
 const cwd=workspace(t),literal="quoted ' value; $(touch unexpected) `touch unexpected`\nnext line";
 const code="import {writeFileSync} from 'node:fs';writeFileSync('literal',process.argv[1]);";
 const result=replacementRun([{name:literal,args:['--input-type=module','-e',code,'--',literal]}],cwd);
 assert.equal(result.status,0,result.stderr);assert.equal(readFileSync(resolve(cwd,'literal'),'utf8'),literal);
 assert.equal(existsSync(resolve(cwd,'unexpected')),false);assert.equal(result.stdout,'CHECK: '+literal+'\n');
});
test('direct node:test files run all tests in separate processes without a controller',t=>{
 const cwd=workspace(t),first=resolve(cwd,'first.test.mjs'),second=resolve(cwd,'second.test.mjs');
 writeFileSync(first,`import test from 'node:test';import {writeFileSync} from 'node:fs';
 globalThis.fileLocalMarker=true;
 test('first file runs',async()=>{await Promise.resolve();writeFileSync('first-pid',String(process.pid));});`);
 writeFileSync(second,`import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync,writeFileSync} from 'node:fs';
 test('second file has a fresh process',()=>{assert.equal(globalThis.fileLocalMarker,undefined);assert.notEqual(Number(readFileSync('first-pid','utf8')),process.pid);writeFileSync('second-pid',String(process.pid));});`);
 const result=replacementRun([{name:'first',args:[first]},{name:'second',args:[second]}],cwd);
 assert.equal(result.status,0,result.stderr);assert.equal((result.stdout.match(/^# pass 1$/gm)??[]).length,2);
 assert.equal((result.stdout.match(/^# fail 0$/gm)??[]).length,2);
 if(process.platform!=='win32'&&typeof process.execve==='function'){
  // The final test is the original scheduler PID, not a worker under a Node controller.
  assert.equal(readFileSync(resolve(cwd,'second-pid'),'utf8'),readFileSync(resolve(cwd,'scheduler-pid'),'utf8'));
 }
});
test('an asynchronous direct node:test failure exits 1 and stops later files',t=>{
 const cwd=workspace(t),first=resolve(cwd,'failing.test.mjs'),second=resolve(cwd,'later.test.mjs');
 writeFileSync(first,`import test from 'node:test';import assert from 'node:assert/strict';
 test('real asynchronous failure',async()=>{await Promise.resolve();assert.fail('expected boundary failure');});`);
 writeFileSync(second,"import {writeFileSync} from 'node:fs';writeFileSync('unexpected','started');");
 const result=replacementRun([{name:'failing',args:[first]},{name:'must not run',args:[second]}],cwd);
 assert.equal(result.status,1,result.stderr);assert.match(result.stdout,/^# fail 1$/m);
 assert.equal(existsSync(resolve(cwd,'unexpected')),false);
});
