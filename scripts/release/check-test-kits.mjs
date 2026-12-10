import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,cpSync} from 'node:fs';
import {resolve,basename} from 'node:path';
import {sign} from 'node:crypto';
import {execFileSync,spawn} from 'node:child_process';
import {sha,verifyKit} from '../../deploy/test-kit/policy.mjs';
const info=JSON.parse(readFileSync('.local/test-kits.json')),key=readFileSync('.local/release-signing/test-ed25519-private.pem');
const selector=process.argv[2];if(selector&&!['--platform','--collector'].includes(selector))throw Error('Use --platform or --collector, or omit for both');
const selected=info.packages.filter(p=>!selector||selector==='--'+p.role);
const run=mkdtempSync(resolve('.local/test-kit-run-')),report={releaseId:info.releaseId,directory:run,environment:'QEMU amd64 in arm64 Colima VM; no real systemd PID1',requestedRoles:selected.map(p=>p.role),roles:[],passed:false};
const args=['--config',resolve('.local/p0/docker'),'--host','unix:///Users/macstudio/.colima/mily-os-p0/docker.sock'];
const docker=a=>execFileSync('docker',[...args,...a],{encoding:'utf8',timeout:120000,maxBuffer:1048576});
async function recorded(a,path){const {openSync,closeSync}=await import('node:fs');const fd=openSync(path,'w',0o600);try{return await new Promise((yes,no)=>{const p=spawn('docker',[...args,...a],{stdio:['ignore',fd,fd]});const t=setTimeout(()=>{p.kill('SIGTERM');no(Error('Docker timeout'))},600000);p.once('error',no);p.once('exit',c=>{clearTimeout(t);yes(c)})})}finally{closeSync(fd)}}
try{for(const pack of selected){
 const dir=resolve(run,pack.role);mkdirSync(dir);const pub=resolve(info.directory,'test-signing-public.pem');verifyKit(pack.directory,pub);if(sha(pack.archive)!==pack.sha256)throw Error('Changed archive');
 execFileSync('python3',['-c',"import tarfile,sys; t=tarfile.open(sys.argv[1]); members=t.getmembers(); assert members; assert all((m.isfile() or m.isdir()) and m.uid==0 and m.gid==0 and m.uname==m.gname=='' and m.mtime==0 and not m.pax_headers and not m.name.startswith('/') and '..' not in m.name.split('/') for m in members)",pack.archive]);
 cpSync(pack.archive,resolve(dir,'package.tar.gz'));cpSync(pack.archive+'.sig',resolve(dir,'package.tar.gz.sig'));cpSync(pub,resolve(dir,'public.pem'));cpSync('scripts/release/test-kit-suite.mjs',resolve(dir,'suite.mjs'));writeFileSync(resolve(dir,'test-input.json'),JSON.stringify({releaseId:info.releaseId,basename:basename(pack.directory),archiveSha256:pack.sha256}));
 for(const name of ['candidate','incompatible']){const sub=resolve(dir,name);mkdirSync(sub);const m=JSON.parse(readFileSync(resolve(pack.directory,'kit.json')));m.releaseId+='-'+name;if(name==='incompatible')m.queueSchema++;writeFileSync(resolve(sub,'kit.json'),JSON.stringify(m,null,2)+'\n');const sums=readFileSync(resolve(pack.directory,'SHA256SUMS'),'utf8').split('\n').map(l=>l.endsWith('  kit.json')?sha(resolve(sub,'kit.json'))+'  kit.json':l).join('\n');writeFileSync(resolve(sub,'SHA256SUMS'),sums);writeFileSync(resolve(sub,'SHA256SUMS.sig'),sign(null,Buffer.from(sums),key))}
 const debian=pack.role==='platform'?'12':'13',suite=debian==='12'?'bookworm':'trixie';cpSync(resolve('.local/release-runtime/debian-deps',suite),resolve(dir,'deps'),{recursive:true});
 writeFileSync(resolve(dir,'Dockerfile'),`FROM mily-test-debian:${debian}-amd64\nCOPY deps /deps\nRUN dpkg -i /deps/*.deb && rm -rf /deps\nCOPY package.tar.gz package.tar.gz.sig public.pem suite.mjs test-input.json /input/\nCOPY candidate /input/candidate\nCOPY incompatible /input/incompatible\nRUN chmod -R a+rX /input\nWORKDIR /lab\nUSER 1000:1000\nENTRYPOINT ["node", "/input/suite.mjs", "${pack.role}"]\n`);
 const tag='mily-kit-test:'+pack.role,name='mily-kit-'+pack.role+'-'+Date.now(),volume=name+'-data';let made=false;const record={role:pack.role,archiveSha256:pack.sha256,portableArchiveVerified:true};report.roles.push(record);
 try{
  console.log('Building '+pack.role+' test image');docker(['run','--rm','--platform','linux/amd64','--network','none','--read-only','--cap-drop','ALL','--user','1000:1000','mily-test-debian:'+debian+'-amd64','node','--version']);if(await recorded(['build','--platform','linux/amd64','--network','none','-t',tag,dir],resolve(dir,'build.log'))!==0)throw Error('Build failed '+dir);
  record.image=JSON.parse(docker(['image','inspect',tag]))[0].Id;docker(['volume','create',volume]);made=true;
  docker(['run','--rm','--platform','linux/amd64','--network','none','--read-only','--cap-drop','ALL','--cap-add','CHOWN','--user','0:0','--mount','type=volume,src='+volume+',dst=/lab','--entrypoint','sh',tag,'-c','touch /lab/.volume-owner && chown 1000:1000 /lab']);
  const code=await recorded(['run','--name',name,'--platform','linux/amd64','--network','none','--read-only','--init','--user','1000:1000','--cap-drop','ALL','--security-opt','no-new-privileges','--cpus','2','--memory','2g','--memory-swap','2g','--pids-limit','128','--tmpfs','/tmp:rw,nosuid,nodev,size=64m','--mount','type=volume,src='+volume+',dst=/lab',tag],resolve(dir,'integration.log'));
  {const state=JSON.parse(docker(['inspect',name]))[0];record.containerState={exitCode:state.State.ExitCode,oomKilled:state.State.OOMKilled,error:state.State.Error};record.isolation={memoryBytes:state.HostConfig.Memory,nanoCpus:state.HostConfig.NanoCpus,pidsLimit:state.HostConfig.PidsLimit}}
  try{docker(['cp',name+':/lab/service.log',resolve(dir,'service.log')])}catch{}
  docker(['cp',name+':/lab/result.json',resolve(dir,'result.json')]);record.result=JSON.parse(readFileSync(resolve(dir,'result.json')));record.exitCode=code;
  if(code!==0||!record.result.passed)throw Error('Integration failed: '+dir+' '+record.result.error);
  // Run actual shell entrypoint as root against the already extracted kit; it must refuse before touching the destination.
  const rootResult=docker(['run','--rm','--platform','linux/amd64','--network','none','--read-only','--user','0:0','--cap-drop','ALL','--tmpfs','/tmp:rw,exec,nosuid,nodev,size=512m','--entrypoint','sh',tag,'-c',`tar --no-same-owner -xzf /input/package.tar.gz -C /tmp || exit 1; /tmp/${basename(pack.directory)}/install.sh /tmp/root-install /input/public.pem; result=$?; test "$result" = 2 && test ! -e /tmp/root-install`]);record.rootInstallRefused=true;
  if(pack.role==='collector'){
   const limited=name+'-budget';try{
    const budgetCode=await recorded(['run','--name',limited,'--platform','linux/amd64','--network','none','--read-only','--init','--user','1000:1000','--cap-drop','ALL','--security-opt','no-new-privileges','--cpus','0.1','--memory','128m','--memory-swap','128m','--pids-limit','32','--mount','type=volume,src='+volume+',dst=/lab','--entrypoint','/lab/restored/milyctl',tag,'once'],resolve(dir,'budget.log'));
    const state=JSON.parse(docker(['inspect',limited]))[0];record.budgetProbe={exitCode:budgetCode,oomKilled:state.State.OOMKilled,memoryBytes:state.HostConfig.Memory,nanoCpus:state.HostConfig.NanoCpus,pidsLimit:state.HostConfig.PidsLimit,scope:'Single failed-network cycle only; not systemd/native VPS/long-term capacity'};
    if(budgetCode!==0||state.State.OOMKilled)throw Error('Collector short budget probe failed');
   }finally{docker(['rm','-f',limited])}
  }
  if(code!==0||!record.result.passed)throw Error('Integration failed: '+dir+' '+record.result.error);console.log(pack.role+': '+record.result.tests.length+' passed');
 }finally{try{docker(['rm','-f',name]);record.containerRemoved=true}catch{}if(made){docker(['volume','rm',volume]);record.volumeRemoved=true}}
 }report.passed=true;
}catch(e){report.error=e.message;process.exitCode=1}
finally{writeFileSync(resolve(run,'driver-result.json'),JSON.stringify(report,null,2)+'\n');writeFileSync('.local/test-kit-check.json',JSON.stringify({directory:run,passed:report.passed})+'\n');console.log(JSON.stringify({directory:run,passed:report.passed,error:report.error}))}
