import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, cpSync } from 'node:fs';
import { resolve } from 'node:path';
import { homedir } from 'node:os';
import { root } from '../lib/foundation.mjs';
import { buildEnvironment, runRecorded } from './process.mjs';
import { cgroupLab } from './cgroup-lab.mjs';

export async function runLab({ directory, baseline, mode, kind, expectedTests, dockerIgnoreSource = 'p0/workshop/.dockerignore' }) {
const env=buildEnvironment(process.env.PATH);
const report={kind:`${kind}-driver`,mode,baseline,steps:[],passed:false};
const dockerArgs=['--config',resolve(root,'.local/p0/docker'),'--host',`unix://${homedir()}/.colima/mily-os-p0/docker.sock`];
const docker=args=>execFileSync('docker',[...dockerArgs,...args],{env,encoding:'utf8',timeout:30000});
const name=`mily-p0-${kind}-${Date.now()}`;
let containerAttempted=false;
const delegation=kind==='executor' ? cgroupLab(env) : null;
let delegated=false;
async function record(label,command,args,cwd,extraEnv={}) {
  console.log(`P0 ${kind} ${label}: ${directory}/${label}.log`);
  const step=await runRecorded({command,args,cwd,env:{...env,...extraEnv},log:resolve(directory,`${label}.log`),timeoutMs:label==='integration' ? 180000 : 900000});
  report.steps.push({label,...step});
  if(!step.passed) throw new Error(`${label} failed; see ${label}.log`);
}
try {
  if(mode==='--local') {
    await record('integration',resolve(root,'.local/p0/toolchain/node_modules/node/bin/node'),['check.mjs'],directory,{P0_WORKERD:resolve(root,'.local/p0/toolchain/node_modules/workerd/bin/workerd')});
  } else {
    cpSync(resolve(root,delegation ? 'p0/executor/Dockerfile' : 'p0/workshop/Dockerfile'),resolve(directory,'Dockerfile'));
    cpSync(resolve(root,'p0/workshop/boot.mjs'),resolve(directory,'boot.mjs'));
    cpSync(resolve(root,dockerIgnoreSource),resolve(directory,'.dockerignore'));
    await record('runtime-image','docker',[...dockerArgs,'build','-t','mily-p0-runtime:local',resolve(root,'p0/runtime')],root);
    const base=JSON.parse(docker(['image','inspect','mily-p0-runtime:local']))[0];
    report.baseImage=base.Id;
    await record('workshop-image','docker',[...dockerArgs,'build','--build-arg',`P0_BASE=${base.Id}`,'-t','mily-p0-workshop:local',directory],root);
    const image=JSON.parse(docker(['image','inspect','mily-p0-workshop:local']))[0];
    report.image={id:image.Id,os:image.Os,arch:image.Architecture};
    if(image.Os!=='linux') throw new Error('Expected Linux image');
    if(delegation){delegated=true;delegation.create();report.delegation={rootMemoryBytes:2147483648,tasksMemoryBytes:402653184,taskMemoryBytes:201326592,swapBytes:0,cgroupNamespace:'host',mount:'dedicated tasks cgroup only'};}
    containerAttempted=true;
    report.isolation={network:'none',readOnly:true,user:'1000:1000',cpus:2,memory:delegation?'1536m':'2g',pids:128};
    await record('integration','docker',[...dockerArgs,'run','--name',name,'--network','none','--read-only','--user','1000:1000','--cap-drop','ALL','--security-opt','no-new-privileges','--cpus','2','--memory',delegation?'1536m':'2g',...(delegation||kind.startsWith('alpha')?['--init']:[]),...(delegation?['--memory-swap','1536m','--cgroupns','host','--cgroup-parent',delegation.path.replace('/sys/fs/cgroup',''),'--mount',`type=bind,src=${delegation.path}/tasks,dst=/run/mily-cgroup`]:[]),'--pids-limit','128','--tmpfs','/tmp:rw,nosuid,nodev,size=512m',image.Id],root);
  }
  report.result=JSON.parse(readFileSync(resolve(directory,'integration.log'),'utf8'));
  if(!report.result.passed || report.result.tests.length!==expectedTests) throw new Error('Incomplete integration report');
  report.passed=true;
} catch(error) {report.error=error.message;process.exitCode=1;}
finally {
  if(containerAttempted) {try{docker(['rm','--force',name]);report.containerRemoved=true;}catch(error){report.cleanupError=error.message;report.passed=false;process.exitCode=1;}}
  if(delegated){try{delegation.remove();report.delegationRemoved=true;}catch(error){report.cleanupError='cgroup delegation cleanup failed';report.passed=false;process.exitCode=1;}}
  writeFileSync(resolve(directory,'driver-result.json'),JSON.stringify(report,null,2)+'\n');
  console.log(`P0 ${kind}: ${report.passed ? 'PASS':'FAIL'}; ${directory}/driver-result.json`);
}
}
