// Offline integration of the signed prebuilt package. The dedicated Colima VM
// supplies the kernel; amd64 is emulated. This is not native VPS acceptance.
import {readFileSync,writeFileSync,mkdtempSync,cpSync} from 'node:fs';
import {resolve} from 'node:path';
import {homedir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {verifyKit} from '../../../deploy/test-kit/policy.mjs';
const [packageArg,keyArg]=process.argv.slice(2);
if(process.argv.length!==4)throw Error('Usage: check-runtime.mjs signed-package public-key');
const packageDir=resolve(packageArg),key=resolve(keyArg),manifest=verifyKit(packageDir,key);
if(manifest.version!=='0.1.0-alpha.1-test.e024')throw Error('E024 package required');
const work=mkdtempSync(resolve('.local/e024-runtime-'));
const dockerArgs=['--config',resolve('.local/p0/docker'),'--host','unix://'+homedir()+'/.colima/mily-os-p0/docker.sock'];
const docker=args=>execFileSync('docker',[...dockerArgs,...args],{encoding:'utf8',timeout:120000,maxBuffer:1048576});
const vm=(args,timeout=30000)=>execFileSync('colima',['ssh','--profile','mily-os-p0','--',...args],{encoding:'utf8',timeout,maxBuffer:1048576});
const id='mily-e024-'+Date.now(),volume=id+'-data',containers=new Set();let made=false,controllerDir;
const report={kind:'prebuilt-runtime',releaseId:manifest.releaseId,directory:work,environment:'Debian 12 amd64 QEMU application with native arm64 Python policy launcher on dedicated Colima VM',nativeVPS:false,systemdPID1:false,controller:'native VM Python outside application cgroup, network namespace only',capacityValidated:false,passed:false,limits:{memoryHighMiB:512,memoryMaxMiB:512,memorySwapMaxMiB:512,cpuQuotaPercent:100,tasksMax:256},stages:[]};
try{
 cpSync(packageDir,resolve(work,'package'),{recursive:true});cpSync(key,resolve(work,'test-signing-public.pem'));cpSync('scripts/release/prebuilt/external-runtime-suite.py',resolve(work,'external-runtime-suite.py'));
 const controller=readFileSync(resolve(work,'external-runtime-suite.py')).toString('base64');
 const extract='import ast,json,sys; t=ast.parse(open(sys.argv[1]).read()); v=[ast.literal_eval(n.value) for n in t.body if isinstance(n,ast.Assign) and any(isinstance(x,ast.Name) and x.id=="TRIAL_EXEC" for x in n.targets)]; assert len(v)==1 and isinstance(v[0],str); print(json.dumps(v[0]))';
 const trialExec=JSON.parse(execFileSync('python3',['-c',extract,resolve(packageDir,'vps.py')],{encoding:'utf8'}));
 report.trialExecSha256=createHash('sha256').update(trialExec).digest('hex');
 writeFileSync(resolve(work,'trial-exec.json'),JSON.stringify(trialExec)+'\n');
 controllerDir=vm(['sudo','python3','-c','import tempfile; print(tempfile.mkdtemp(prefix="mily-e024-controller-"))']).trim();
 if(!/^\/tmp\/mily-e024-controller-[a-zA-Z0-9_-]+$/.test(controllerDir))throw Error('Unexpected controller directory');
 vm(['sudo','python3','-c','import pathlib,base64,sys; p=pathlib.Path(sys.argv[1])/"suite.py"; p.write_bytes(base64.b64decode(sys.argv[2])); p.chmod(0o600)',controllerDir,controller]);
 vm(['sudo','python3','-c','import pathlib,base64,sys; p=pathlib.Path(sys.argv[1])/"trial-exec.json"; p.write_bytes(base64.b64decode(sys.argv[2])); p.chmod(0o600)',controllerDir,Buffer.from(JSON.stringify(trialExec)).toString('base64')]);
 writeFileSync(resolve(work,'Dockerfile'),'FROM sha256:2ae8d6766c5ce058fe55cb8ce70d7baf63ecbcf2c5098e9e2f2562cefb2d5d99\nUSER 0:0\nRUN rm -rf /input\nCOPY package /input/package\nCOPY test-signing-public.pem /input/\nRUN chmod -R a+rX /input\nUSER 1000:1000\nENTRYPOINT ["sh"]\n');
 try{writeFileSync(resolve(work,'image.log'),docker(['build','--platform','linux/amd64','--network','none','-t','mily-prebuilt-test:e024',work]))}catch(e){writeFileSync(resolve(work,'image.log'),String(e.stdout??'')+String(e.stderr??''));throw e}
 report.image=JSON.parse(docker(['image','inspect','mily-prebuilt-test:e024']))[0].Id;
 docker(['volume','create',volume]);made=true;
 docker(['run','--rm','--platform','linux/amd64','--network','none','--read-only','--user','0:0','--cap-drop','ALL','--cap-add','CHOWN','--mount','type=volume,src='+volume+',dst=/lab','--entrypoint','sh',report.image,'-c','touch /lab/.owner && chown 1000:1000 /lab']);
 const nativeMounts=[['/usr/bin/python3.12','/usr/bin/python3.12'],['/usr/lib/python3.12','/usr/lib/python3.12'],['/usr/lib/aarch64-linux-gnu','/usr/lib/aarch64-linux-gnu'],['/usr/lib/aarch64-linux-gnu/ld-linux-aarch64.so.1','/lib/ld-linux-aarch64.so.1']];
 report.workloadLauncher={interpreter:'/usr/bin/python3.12',architecture:'native aarch64 fixture; target VPS uses native amd64 Python',readOnlyMounts:nativeMounts,reason:'QEMU guest PR_SET/GET_THP_DISABLE returned EINVAL; same signed policy runs natively inside workload cgroup'};
 const nativeArgs=nativeMounts.flatMap(([src,dst])=>['--mount','type=bind,src='+src+',dst='+dst+',readonly']);
 for(const stage of ['install','initialize','serve']){
  const name=id+'-'+stage;
  const container=docker(['create','--name',name,'--platform','linux/amd64','--network','none','--read-only','--init','--user','1000:1000','--cap-drop','ALL','--security-opt','no-new-privileges','--cpus','1','--memory','512m','--memory-swap','1024m','--pids-limit','256','--tmpfs','/tmp:rw,nosuid,nodev,size=32m','--mount','type=volume,src='+volume+',dst=/lab',...nativeArgs,'--entrypoint','/usr/bin/python3.12',report.image,'-c',trialExec,'/bin/sleep','900']).trim();
  containers.add(name);docker(['start',name]);
  const state=JSON.parse(docker(['inspect',name]))[0];
  // Docker exposes memory.max/swap.max/cpu.max/pids.max, but no memory.high.
  // Set only this newly created container's cgroup, after matching its full ID.
  const configure='import pathlib,sys,json\npid,ident=sys.argv[1:]\nlines=pathlib.Path("/proc/"+pid+"/cgroup").read_text().splitlines()\npaths=[x[3:] for x in lines if x.startswith("0::")]\nassert len(paths)==1 and ident in paths[0] and ".." not in paths[0].split("/")\np=pathlib.Path("/sys/fs/cgroup")/paths[0].lstrip("/")\n(p/"memory.high").write_text("536870912")\nprint(json.dumps({n:(p/n).read_text().strip() for n in ["memory.high","memory.max","memory.swap.max","cpu.max","pids.max"]}))';
  const controls=JSON.parse(vm(['sudo','python3','-c',configure,String(state.State.Pid),container]));
  if(controls['memory.high']!=='536870912'||controls['memory.max']!=='536870912'||controls['memory.swap.max']!=='536870912'||controls['pids.max']!=='256'||controls['cpu.max']!=='100000 100000')throw Error('Test cgroup controls did not match the trial profile');
  let controllerExitCode=0;
  try{
   writeFileSync(resolve(work,stage+'.log'),vm(['sudo','nsenter','--target',String(state.State.Pid),'--net','--','/usr/bin/python3',controllerDir+'/suite.py',stage,name,String(state.State.Pid),container,controllerDir+'/trial-exec.json'],600000));
  }catch(e){
   controllerExitCode=Number.isInteger(e.status)?e.status:1;
   writeFileSync(resolve(work,stage+'.log'),String(e.stdout??'')+String(e.stderr??''));
  }
  const active=JSON.parse(docker(['inspect',name]))[0];
  const entry={stage,controls,controllerExitCode,baselineRunning:active.State.Running,oomKilled:active.State.OOMKilled,passed:false};
  for(const f of ['memory-'+stage+'.json','metrics-'+stage+'.json','memory-'+stage+'.log']){
   try{docker(['cp',name+':/lab/'+f,resolve(work,f)]);if(f.endsWith('.json'))entry[f.startsWith('metrics')?'metrics':'result']=JSON.parse(readFileSync(resolve(work,f)))}catch(e){entry.copyError=e.message.slice(0,300)}
  }
  entry.passed=controllerExitCode===0&&entry.baselineRunning&&!entry.oomKilled&&entry.result?.passed===true&&entry.result.tests.length===({install:2,initialize:3,serve:4})[stage]&&entry.result.tests.every(t=>t.status==='passed')&&entry.metrics?.stageExitCode===0&&Object.keys(entry.metrics.errors).length===0&&entry.metrics['memory.events'].oom===0&&entry.metrics['memory.events'].oom_kill===0;
  report.stages.push(entry);docker(['stop','--time','15',name]);docker(['rm',name]);containers.delete(name);console.log(JSON.stringify({stage,passed:entry.passed,peak:entry.metrics?.['memory.peak'],error:entry.result?.error}));
  if(!entry.passed)throw Error(stage+' failed; preserve evidence, do not claim native capacity failure');
 }
 report.passed=true;
}catch(error){report.error=error.message;process.exitCode=1}
finally{
 report.cleanupErrors=[];
 for(const name of containers){
  try{writeFileSync(resolve(work,name+'-failure.log'),docker(['logs',name]))}catch{}
  try{docker(['rm','-f',name])}catch(e){report.cleanupErrors.push({container:name,error:e.message.slice(0,300)})}
 }
 if(made)try{docker(['volume','rm',volume])}catch(e){report.cleanupErrors.push({volume,error:e.message.slice(0,300)})}
 if(controllerDir)try{
  const fallback=JSON.parse(vm(['sudo','python3','-c','import pathlib,sys,json; p=pathlib.Path(sys.argv[1]); print(json.dumps({str(f.relative_to(p)):json.loads(f.read_text()) for f in p.glob("external-*/*.json")}))',controllerDir]));
  writeFileSync(resolve(work,'controller-fallback.json'),JSON.stringify(fallback,null,2)+'\n');
  vm(['sudo','python3','-c','import pathlib,sys,shutil; p=pathlib.Path(sys.argv[1]); assert p.parent==pathlib.Path("/tmp") and p.name.startswith("mily-e024-controller-") and p.lstat().st_uid==0 and not p.lstat().st_mode & 0o022; shutil.rmtree(p)',controllerDir]);
 }catch(e){report.cleanupErrors.push({controllerDirectory:controllerDir,error:e.message.slice(0,300)})}
 if(report.cleanupErrors.length){report.passed=false;process.exitCode=1;}
 writeFileSync(resolve(work,'result.json'),JSON.stringify(report,null,2)+'\n');writeFileSync('.local/e024-runtime-last.json',JSON.stringify({directory:work,passed:report.passed})+'\n');console.log(JSON.stringify({directory:work,passed:report.passed,error:report.error}));
}
