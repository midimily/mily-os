// Local P0 lab only. No checkout mount, external traffic or user-supplied image.
import {createHash,randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {cpSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {join,resolve} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {root} from '../lib/foundation.mjs';
import {buildEnvironment} from '../p0/process.mjs';
import {unpack} from '../../tools/beta-kit/verify.mjs';
import {buildKit} from './kit.mjs';
import {observation} from './observe-report.mjs';
import {makeReview,verifyReview} from './observe-evidence.mjs';

process.umask(0o077);
const p0=join(root,'.local/p0'),store=join(p0,'evidence/beta-observe');
const env=buildEnvironment(process.env.PATH);
const exec=(file,args,options={})=>execFileSync(file,args,{env,encoding:'utf8',cwd:root,timeout:60000,
  maxBuffer:32*1024*1024,stdio:'pipe',...options});
const local=['--config',join(p0,'docker'),'--host','unix://'+homedir()+'/.colima/mily-os-p0/docker.sock'];
const docker=(...args)=>exec('docker',[...local,...args]).trim();
const load=f=>JSON.parse(readFileSync(f,'utf8'));
const save=(f,v)=>writeFileSync(f,JSON.stringify(v,null,2)+'\n',{mode:0o600});
const sha=f=>createHash('sha256').update(readFileSync(f)).digest('hex');
function check(ok,reason){if(!ok)throw Error(reason);}

function prepare(work,mode,image,invite){
  const stage=join(work,'run'),file=f=>join(stage,f);
  mkdirSync(stage,{mode:0o700});
  const node=realpathSync(join(p0,'toolchain/node_modules/node/bin/node'));
  const run=(...args)=>JSON.parse(exec(node,args));
  const kit=buildKit(join(work,'candidate'));
  for(const role of ['runtime','operator','sdk'])
    unpack(kit.directory+'/release',kit.directory+'/trust/verify.pem',role,kit.receiver,file(role));
  run(file('sdk/cli.mjs'),'init','both','demo-queue','test',file('product'));
  const report=run(file('sdk/cli.mjs'),'check',file('product'));
  check(report.reported===false&&report.business.dailyPoints===1536,'invalid_fixture');
  const example=f=>load(join(root,'docs/integration/beta',f+'.json'));
  const people=invite?{reviewer:'reviewer'}:{};
  save(file('product.json'),{...example('product'),...people});
  save(file('policy.json'),{...example('policy'),...people,manifestSha256:report.business.sha256,
    ...(invite?{kitKeySha256:kit.keySha256}:{})});
  if(invite){
    cpSync(kit.directory,file('candidate'),{recursive:true});
    cpSync(join(root,'tools/beta-kit/verify.mjs'),file('tools/beta-kit/verify.mjs'));
    cpSync(join(root,'scripts/beta/observe-invitation.mjs'),file('observe-invitation.mjs'));
  }
  run('scripts/beta/operator.mjs','keys',file('keys'));
  const release=run('scripts/p0/alpha-build.mjs','--beta-test',file('keys/verify.pem'));
  cpSync(release.directory,file('release'),{recursive:true});
  const {checkout}=load(join(p0,'alpha-build.json'));
  const {buildSync}=createRequire(join(checkout,'packages/workshop-backend/package.json'))('esbuild');
  buildSync({entryPoints:[join(root,'scripts/beta/operator.mjs')],bundle:true,platform:'node',target:'node24',
    format:'esm',define:{MILY_BETA_TEST_PUBLIC_KEY:'true'},outfile:file('scripts/beta/operator.mjs')});
  cpSync(join(root,'scripts/beta/observe-guest.mjs'),file('guest.mjs'));
  cpSync(join(root,'scripts/beta/observe-accounting.mjs'),file('observe-accounting.mjs'));
  const identity={mode,image,accounting:sha(file('observe-accounting.mjs')),...(invite?{flow:'invitation-v1',operator:sha(file('scripts/beta/operator.mjs')),
    workflow:sha(file('observe-invitation.mjs')),kitRelease:sha(file('candidate/release/release.json'))}:{}),build:release.buildId,release:sha(file('release/release.json')),kit:kit.version,
    receiver:kit.receiver,manifest:report.business.sha256,driver:sha(file('guest.mjs')),
    packages:Object.fromEntries(kit.packages.map(p=>[p.role,p.sha256]))};
  save(file('identity.json'),identity);
  if(mode==='rehearsal')return {identity,stage,node};
  const input=exec('tar',['--format=ustar','-C',stage,'-cf','-','.'],{encoding:null,env:{...env,COPYFILE_DISABLE:'1'}});
  return {identity,input};
}

function status(name){
  check(/^mily-beta-observe-(quick|day)-[0-9a-f]{16}$/.test(name),'invalid_run_name');
  const dir=join(store,name),{id,identity}=load(join(dir,'launch.json'));
  check(/^[a-f0-9]{64}$/.test(id),'invalid_container_id');
  const [info]=JSON.parse(docker('inspect','--type','container',id)),h=info.HostConfig;
  check(info.Name==='/'+name&&info.Id===id&&info.Image===identity.image&&info.Config.User==='1000:1000'&&
    h.NetworkMode==='none'&&h.ReadonlyRootfs&&h.NanoCpus===2e9&&h.Memory===1536*2**20&&h.MemorySwap===h.Memory&&
    info.Mounts.every(m=>m.Type==='tmpfs')&&!h.Privileged&&h.CapDrop.includes('ALL'),'isolation_mismatch');
  const logs=docker('logs',id);
  const state=info.State;
  const container={
    running:state.Status==='running',exit:state.Status==='exited'?state.ExitCode:null,oom:state.OOMKilled,
    restarts:info.RestartCount,startedAt:Date.parse(state.StartedAt),
    finishedAt:state.Status==='exited'?Date.parse(state.FinishedAt):null};
  const events=logs?logs.split('\n').map(line=>JSON.parse(line)):[];
  const report=observation(identity,events,container);
  const result={name,...report,container};
  if(!state.Running){
    const file=join(dir,'events.jsonl');
    writeFileSync(file,logs+'\n');
    result.eventsSha256=sha(file);
    if(identity.flow==='invitation-v1'&&['quick_verified','day_observed'].includes(report.state)){
      const review=makeReview(identity,container,events,result.eventsSha256);
      const path=join(dir,'review.json');
      if(!lstatSync(path,{throwIfNoEntry:false}))writeFileSync(path,review.data,{mode:0o600,flag:'wx',flush:true});
      check(lstatSync(path).isFile()&&sha(path)===review.sha256,'review_mismatch');
      result.reviewSha256=review.sha256;
    }
  }
  save(join(dir,'result.json'),result);
  return result;
}

function launch(mode,invite){
  const name='mily-beta-observe-'+mode+'-'+randomBytes(8).toString('hex');
  const dir=join(store,name);
  mkdirSync(store,{recursive:true,mode:0o700});
  // Only hold the launch lock until Docker can report the running container.
  const lock=new DatabaseSync(join(store,'launch.sqlite'));
  const work=mkdtempSync(join(p0,'observe-'));
  try{
    lock.exec('BEGIN IMMEDIATE');
    check(!docker('ps','--filter','name=mily-beta-observe-','--filter','name=mily-e033c-','-q'),'observation_already_running');
    const image=docker('image','inspect','mily-p0-runtime:local','--format','{{.Id}}');
    check(/^sha256:[a-f0-9]{64}$/.test(image),'missing_runtime');
    mkdirSync(dir,{mode:0o700});
    const {identity,input}=prepare(work,mode,image,invite);
    const id=docker('run','-d','--name',name,'--init','--network','none','--pull','never',
      '--user','1000:1000','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges',
      '--memory','1536m','--memory-swap','1536m','--cpus','2','--pids-limit','128',
      '--tmpfs','/tmp:rw,nosuid,nodev,size=256m','--log-driver','json-file','--log-opt','max-size=4m','--log-opt','max-file=1',
      '--entrypoint','/bin/sh',image,'-ec',
      'i=0; until test -f /tmp/ready; do i=$((i+1)); test "$i" -lt 60; sleep 1; done; cd /tmp/run; exec timeout -k 10s '+
        (mode==='day'?'90000s':'90s')+' node --no-warnings guest.mjs');
    check(/^[a-f0-9]{64}$/.test(id),'invalid_docker_id');
    save(join(dir,'launch.json'),{id,identity});
    exec('docker',[...local,'exec','-i',id,'/bin/sh','-ec','umask 077; mkdir /tmp/run; cd /tmp/run; tar -xf -; touch /tmp/ready'],{input});
    return name;
  }finally{lock.close();rmSync(work,{recursive:true,force:true});}
}

// Test the same invitation driver against a packaged platform on loopback.
// No Docker, Linux measurements or day credit in this mode.
function rehearse(){
  const work=mkdtempSync(join(p0,'invite-rehearsal-'));
  try{
    const {stage,node,identity}=prepare(work,'rehearsal',null,true);
    const workerd=realpathSync(join(p0,'toolchain/node_modules/workerd/bin/workerd'));
    const startedAt=Date.now();
    let output,exit=0;
    try{
      output=exec(node,['--no-warnings','guest.mjs',workerd],{cwd:stage,timeout:90000});
    }catch(error){
      if(!error.stdout||error.status!==1)throw Error('rehearsal_failed');
      output=error.stdout;
      exit=1;
    }
    const finishedAt=Date.now();
    const rows=output.trim().split('\n').map(line=>JSON.parse(line));
    const result=observation(identity,rows,{startedAt,finishedAt,running:false,exit});
    mkdirSync(store,{recursive:true,mode:0o700});
    const dir=mkdtempSync(join(store,'rehearsal-'));
    writeFileSync(join(dir,'events.jsonl'),output);
    result.eventsSha256=sha(join(dir,'events.jsonl'));
    save(join(dir,'result.json'),result);
    return result;
  }finally{rmSync(work,{recursive:true,force:true});}
}

async function start(mode,invite){
  const name=launch(mode,invite);
  console.error('mily-os · pnpm --silent beta:observe status '+name);
  for(let i=0;i<(invite&&mode==='day'?150:90);i++){
    await wait(1000);
    const state=docker('inspect','--type','container','--format','{{.State.Status}}',name);
    if(state!=='running'||mode==='day'&&docker('logs','--tail','1',name).includes('"type":"tick"'))break;
  }
  return status(name);
}

try{
  const [action,name,...extra]=process.argv.slice(2);
  const invite=name==='--invite';
  let report;
  if(action==='verify'){
    check(name&&extra.length===1&&/^[a-f0-9]{64}$/.test(extra[0]),'usage');
    const stat=lstatSync(name);
    check(stat.isFile()&&stat.size<=4*1024*1024,'invalid_review');
    report=verifyReview(readFileSync(name),extra[0]);
  }else{
    check(!extra.length&&(action==='status'?!!name:action==='rehearsal'?name===undefined:
      ['quick','day'].includes(action)&&(name===undefined||invite)),'usage');
    report=action==='status'?status(name):action==='rehearsal'?rehearse():await start(action,invite);
  }
  console.log(JSON.stringify(report,null,2));
  if(report.state==='incomplete'||action==='quick'&&report.state!=='quick_verified')process.exitCode=2;
}catch(error){
  console.error(error.message==='usage'?'pnpm beta:observe rehearsal | quick [--invite] | day [--invite] | status NAME | verify FILE SHA256':
    /^[a-z_]+$/.test(error.message)?error.message:'beta_observation_unavailable');
  process.exitCode=1;
}
