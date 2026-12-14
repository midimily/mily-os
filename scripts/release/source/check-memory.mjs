import {readFileSync,writeFileSync,mkdtempSync,cpSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {homedir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {runRecorded} from '../../p0/process.mjs';
const [sourceArg,budgetArg='512',controller='python',mode='all',seedArg]=process.argv.slice(2),budget=Number(budgetArg);
if(!sourceArg||process.argv.length>7||![384,512,640,768,900].includes(budget)||!['python','node'].includes(controller)||!['all','build-only','runtime-only'].includes(mode)||(mode==='runtime-only'?!seedArg||controller!=='python':!!seedArg))throw Error('Usage: check-memory.mjs exported-source-directory [384|512|640|768|900] [python|node] [all|build-only|runtime-only] [runtime-candidate]');
const stages=mode==='all'?['build','install','initialize','serve']:mode==='build-only'?['build']:['install','initialize','serve'];
const policy=JSON.parse(readFileSync(resolve(sourceArg,'mily-os-source/deploy/test-kit/resources.json')));
const runtimeBudget=mode==='all'&&policy.phases?policy.phases.runtime.serviceMemoryMaxMiB:budget;
const work=mkdtempSync(resolve('.local/e023-memory-'));
const dockerArgs=['--config',resolve('.local/p0/docker'),'--host','unix://'+homedir()+'/.colima/mily-os-p0/docker.sock'];
const docker=args=>execFileSync('docker',[...dockerArgs,...args],{encoding:'utf8',timeout:120000,maxBuffer:1048576});
const name='mily-capacity-'+Date.now(),volume=name+'-data';let made=false;
const report={kind:mode==='all'?'platform-memory-stages':mode==='build-only'?'platform-memory-build-repeat':'platform-memory-runtime-only',requiredStages:stages,directory:work,passed:false,budgetMiB:budget,runtimeBudgetMiB:runtimeBudget,cpu:1,swapMiB:0,controller,execution:'Debian12 amd64 QEMU on arm64 VM; not native VPS or systemd PID1',stages:[]};
async function run(label,args){return runRecorded({command:'docker',args:[...dockerArgs,...args],cwd:process.cwd(),env:process.env,log:resolve(work,label+'.log'),timeoutMs:1200000})}
try{
 cpSync(resolve(sourceArg,'mily-os-source'),resolve(work,'source'),{recursive:true});
 if(seedArg){cpSync(resolve(seedArg),resolve(work,'seed-candidate'),{recursive:true});report.seed=JSON.parse(readFileSync(resolve(seedArg,'kit.json')))}
 for(const f of ['memory-build-suite.mjs','memory-runtime-suite.mjs','memory-runtime-lite.py','memory-metrics.py'])cpSync(resolve('scripts/release/source',f),resolve(work,f));
 writeFileSync(resolve(work,'Dockerfile'),'FROM sha256:2ae8d6766c5ce058fe55cb8ce70d7baf63ecbcf2c5098e9e2f2562cefb2d5d99\nUSER 0:0\nCOPY source /input/current-source\n'+(seedArg?'COPY seed-candidate /input/seed-candidate\n':'')+'COPY memory-build-suite.mjs memory-runtime-suite.mjs memory-runtime-lite.py memory-metrics.py /input/\nRUN chmod -R a+rX /input/current-source /input/memory-*'+(seedArg?' /input/seed-candidate':'')+'\nUSER 1000:1000\nENTRYPOINT ["sh"]\n');
 const build=await run('image',['build','--platform','linux/amd64','--network','none','-t','mily-memory-test:e023',work]);if(!build.passed)throw Error('Image preparation failed');
 report.image=JSON.parse(docker(['image','inspect','mily-memory-test:e023']))[0].Id;
 docker(['volume','create',volume]);made=true;
 docker(['run','--rm','--platform','linux/amd64','--network','none','--read-only','--user','0:0','--cap-drop','ALL','--cap-add','CHOWN','--mount','type=volume,src='+volume+',dst=/lab','--entrypoint','sh',report.image,'-c','touch /lab/.owner && chown 1000:1000 /lab']);
 if(seedArg)docker(['run','--rm','--platform','linux/amd64','--network','none','--read-only','--user','1000:1000','--cap-drop','ALL','--security-opt','no-new-privileges','--cpus','1','--memory',budget+'m','--memory-swap',budget+'m','--mount','type=volume,src='+volume+',dst=/lab',report.image,'-c','mkdir /lab/output && cp -R /input/current-source /lab/source && cp -R /input/seed-candidate /lab/output/mily-os-platform']);
 for(const stage of stages){
  const stageBudget=stage==='build'?budget:runtimeBudget;
  const container=name+'-'+stage;
  const command=stage==='build'?'node /input/memory-build-suite.mjs':controller==='python'?'python3 /input/memory-runtime-lite.py '+stage:'node /input/memory-runtime-suite.mjs '+stage;
  const wrapper=command+'; code=$?; python3 /input/memory-metrics.py '+stage+' "$code"; metrics=$?; if [ "$metrics" -ne 0 ]; then exit "$metrics"; fi; exit "$code"';
  const result=await run(stage,['run','--name',container,'--platform','linux/amd64','--network','none','--read-only','--init','--user','1000:1000','--cap-drop','ALL','--security-opt','no-new-privileges','--cpus','1','--memory',stageBudget+'m','--memory-swap',stageBudget+'m','--pids-limit','256','--tmpfs','/tmp:rw,nosuid,nodev,size=64m','--mount','type=volume,src='+volume+',dst=/lab',report.image,'-c',wrapper]);
  const state=JSON.parse(docker(['inspect',container]))[0];
  const entry={name:stage,budgetMiB:stageBudget,passed:false,exitCode:state.State.ExitCode,oomKilled:state.State.OOMKilled};
  for(const f of ['memory-'+stage+'.json','metrics-'+stage+'.json']){
   try{docker(['cp',container+':/lab/'+f,resolve(work,f)]);entry[f.startsWith('metrics')?'metrics':'result']=JSON.parse(readFileSync(resolve(work,f)))}catch(e){entry.copyError=e.message.slice(0,400)}
  }
  if(stage!=='build')try{docker(['cp',container+':/lab/memory-'+stage+'.log',resolve(work,'memory-'+stage+'.log')])}catch{}
  entry.passed=!!(result.passed&&entry.result?.passed&&entry.metrics&&Object.keys(entry.metrics.errors).length===0&&!entry.oomKilled&&entry.metrics['memory.events'].oom===0&&entry.metrics['memory.events'].oom_kill===0);
  if(stage==='build'&&entry.passed)docker(['cp',container+':/lab/output/mily-os-platform',resolve(work,'candidate')]);
  report.stages.push(entry);docker(['rm','-f',container]);
  console.log(JSON.stringify({stage,passed:entry.passed,peakBytes:entry.metrics?.['memory.peak'],oom:entry.metrics?.['memory.events']?.oom}));
  if(!entry.passed)throw Error(stage+' did not pass within '+stageBudget+' MiB');
 }
 report.passed=true;
}catch(e){report.error=e.message;process.exitCode=1}
finally{
 for(const stage of ['build','install','initialize','serve'])try{docker(['rm','-f',name+'-'+stage])}catch{}
 if(made)docker(['volume','rm',volume]);
 writeFileSync(resolve(work,'result.json'),JSON.stringify(report,null,2)+'\n');writeFileSync('.local/e023-memory-last.json',JSON.stringify({directory:work,passed:report.passed,budgetMiB:budget})+'\n');console.log(JSON.stringify({directory:work,passed:report.passed,error:report.error}));
}
