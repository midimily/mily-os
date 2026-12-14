import {readFileSync,writeFileSync,mkdtempSync,cpSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {homedir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {runRecorded} from '../../p0/process.mjs';
const [sdkArg,sourceArg]=process.argv.slice(2);
if(process.argv.length!==4)throw Error('Usage: check-platform.mjs sdk-output-directory exported-source-directory');
const sdk=resolve(sdkArg),source=resolve(sourceArg),work=mkdtempSync(resolve('.local/e022-integration-'));
const args=['--config',resolve('.local/p0/docker'),'--host','unix://'+homedir()+'/.colima/mily-os-p0/docker.sock'];
const docker=a=>execFileSync('docker',[...args,...a],{encoding:'utf8',timeout:120000,maxBuffer:1048576});
const name='mily-source-'+Date.now(),volume=name+'-data';
const report={kind:'e022-hybrid-driver',directory:work,environment:'QEMU amd64 on isolated Colima arm64; not native VPS or systemd PID1',passed:false};
let made=false;
async function run(label,a){const result=await runRecorded({command:'docker',args:[...args,...a],cwd:process.cwd(),env:process.env,log:resolve(work,label+'.log'),timeoutMs:1200000});if(!result.passed)throw Error(label+' failed: '+work);return result}
try{
 const index=JSON.parse(readFileSync(resolve(sdk,'sdk-index.json')));
 cpSync(index.archive,resolve(work,'sdk.tar.gz'));cpSync(index.archive+'.sig',resolve(work,'sdk.tar.gz.sig'));cpSync(resolve(sdk,'sdk-public.pem'),resolve(work,'sdk-public.pem'));
 cpSync(resolve(source,'mily-os-source'),resolve(work,'source'),{recursive:true});cpSync('scripts/release/source/integration.mjs',resolve(work,'integration.mjs'));
 const a=JSON.parse(readFileSync('.local/p0/alpha-release.json'));
 const {pathToFileURL}=await import('node:url'),{hashPassword}=await import(pathToFileURL(a.directory+'/password.mjs'));
 writeFileSync(resolve(work,'expectations.json'),JSON.stringify({storageContract:a.compatibility.storageContract,passwordHash:Buffer.from(await hashPassword('sdk_vector','synthetic-e022-password')).toString('hex')}));
 cpSync('.local/source-inputs/debian-python',resolve(work,'python'),{recursive:true});
 writeFileSync(resolve(work,'Dockerfile'),'FROM mily-kit-test:platform\nUSER 0:0\nCOPY python /python\nRUN dpkg -i /python/lib*.deb /python/media-types*.deb /python/readline-common*.deb\nRUN dpkg -i /python/python3.11-minimal_*.deb\nRUN dpkg -i /python/python3-minimal_*.deb\nRUN dpkg -i /python/python3.11_*.deb /python/python3_*.deb && rm -rf /python\nCOPY source /input/source\nCOPY sdk.tar.gz sdk.tar.gz.sig sdk-public.pem expectations.json integration.mjs /input/\nRUN chmod -R a+rX /input\nUSER 1000:1000\nENTRYPOINT ["node", "/input/integration.mjs"]\n');
 await run('image',['build','--platform','linux/amd64','--network','none','-t','mily-source-test:e022',work]);
 report.image=JSON.parse(docker(['image','inspect','mily-source-test:e022']))[0].Id;
 docker(['volume','create',volume]);made=true;
 docker(['run','--rm','--platform','linux/amd64','--network','none','--read-only','--user','0:0','--cap-drop','ALL','--cap-add','CHOWN','--mount','type=volume,src='+volume+',dst=/lab','--entrypoint','sh',report.image,'-c','touch /lab/.owner && chown 1000:1000 /lab']);
 try{await run('integration',['run','--name',name,'--platform','linux/amd64','--network','none','--read-only','--init','--user','1000:1000','--cap-drop','ALL','--security-opt','no-new-privileges','--cpus','2','--memory','2g','--memory-swap','2g','--pids-limit','256','--tmpfs','/tmp:rw,nosuid,nodev,size=128m','--mount','type=volume,src='+volume+',dst=/lab',report.image]);}
 finally{
  for(const file of ['hybrid-result.json','build.log','installation.log','service.log'])try{docker(['cp',name+':/lab/'+file,resolve(work,file)])}catch{}
  const state=JSON.parse(docker(['inspect',name]))[0];report.state={exitCode:state.State.ExitCode,oomKilled:state.State.OOMKilled,memoryBytes:state.HostConfig.Memory};
 }
 report.result=JSON.parse(readFileSync(resolve(work,'hybrid-result.json')));if(!report.result.passed)throw Error('Hybrid integration failed');report.passed=true;
}catch(e){report.error=e.message;process.exitCode=1}
finally{
 try{docker(['rm','-f',name])}catch{}if(made)docker(['volume','rm',volume]);
 writeFileSync(resolve(work,'driver-result.json'),JSON.stringify(report,null,2)+'\n');writeFileSync('.local/e022-last-check.json',JSON.stringify({directory:work,passed:report.passed})+'\n');console.log(JSON.stringify({directory:work,passed:report.passed,error:report.error}));
}
