import {readFileSync,writeFileSync,mkdtempSync,cpSync} from 'node:fs';
import {resolve} from 'node:path';
import {homedir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {runRecorded} from '../../p0/process.mjs';
const [sourceArg]=process.argv.slice(2);
if(process.argv.length!==3)throw Error('Usage: check-cwd.mjs exported-source-directory');
const work=mkdtempSync(resolve('.local/e022-cwd-'));
const dockerArgs=['--config',resolve('.local/p0/docker'),'--host','unix://'+homedir()+'/.colima/mily-os-p0/docker.sock'];
const docker=args=>execFileSync('docker',[...dockerArgs,...args],{encoding:'utf8',timeout:120000,maxBuffer:1048576});
const name='mily-cwd-'+Date.now(),volume=name+'-data';let made=false;
const report={kind:'e022-cwd-driver',passed:false,directory:work,environment:'Debian 12 amd64 QEMU in dedicated arm64 VM; not native VPS'};
async function run(label,args){const r=await runRecorded({command:'docker',args:[...dockerArgs,...args],cwd:process.cwd(),env:process.env,log:resolve(work,label+'.log'),timeoutMs:900000});if(!r.passed)throw Error(label+' failed');return r}
try{
 cpSync(resolve(sourceArg,'mily-os-source'),resolve(work,'source'),{recursive:true});
 cpSync('scripts/release/source/cwd-suite.mjs',resolve(work,'cwd-suite.mjs'));
 writeFileSync(resolve(work,'Dockerfile'),'FROM sha256:2ae8d6766c5ce058fe55cb8ce70d7baf63ecbcf2c5098e9e2f2562cefb2d5d99\nUSER 0:0\nCOPY source /input/fixed-source\nCOPY cwd-suite.mjs /input/cwd-suite.mjs\nRUN chmod -R a+rX /input/fixed-source /input/cwd-suite.mjs\nUSER 1000:1000\nENTRYPOINT ["node", "/input/cwd-suite.mjs"]\n');
 await run('image',['build','--platform','linux/amd64','--network','none','-t','mily-cwd-test:e022',work]);
 report.image=JSON.parse(docker(['image','inspect','mily-cwd-test:e022']))[0].Id;
 docker(['volume','create',volume]);made=true;
 docker(['run','--rm','--platform','linux/amd64','--network','none','--read-only','--user','0:0','--cap-drop','ALL','--cap-add','CHOWN','--mount','type=volume,src='+volume+',dst=/lab','--entrypoint','sh',report.image,'-c','touch /lab/.owner && chown 1000:1000 /lab']);
 try{await run('regression',['run','--name',name,'--platform','linux/amd64','--network','none','--read-only','--init','--user','1000:1000','--cap-drop','ALL','--security-opt','no-new-privileges','--cpus','2','--memory','2g','--memory-swap','2g','--pids-limit','256','--tmpfs','/tmp:rw,nosuid,nodev,size=128m','--mount','type=volume,src='+volume+',dst=/lab',report.image]);}
 finally{
  for(const file of ['cwd-result.json','cwd-build.log','expected-cwd-error.log'])try{docker(['cp',name+':/lab/'+file,resolve(work,file)])}catch{}
  const state=JSON.parse(docker(['inspect',name]))[0];report.state={exitCode:state.State.ExitCode,oomKilled:state.State.OOMKilled,memoryBytes:state.HostConfig.Memory};
 }
 report.result=JSON.parse(readFileSync(resolve(work,'cwd-result.json')));if(!report.result.passed)throw Error('Cwd regression failed');report.passed=true;
}catch(e){report.error=e.message;process.exitCode=1}
finally{
 try{docker(['rm','-f',name])}catch{}if(made)docker(['volume','rm',volume]);
 writeFileSync(resolve(work,'driver-result.json'),JSON.stringify(report,null,2)+'\n');writeFileSync('.local/e022-cwd-last.json',JSON.stringify({directory:work,passed:report.passed})+'\n');console.log(JSON.stringify({directory:work,passed:report.passed,error:report.error}));
}
