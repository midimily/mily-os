// Disposable Linux lab, or an explicitly synthetic localhost rehearsal.
import {execFileSync,spawn} from 'node:child_process';
import {once as event} from 'node:events';
import {randomBytes,createHash} from 'node:crypto';
import {readFileSync,realpathSync,writeFileSync,unlinkSync,statfsSync} from 'node:fs';
import {resolve} from 'node:path';
import {request} from 'node:https';
import {createServer} from 'node:net';
import {setTimeout as wait} from 'node:timers/promises';
import {hashPassword} from './release/password.mjs';
import {hostInventory} from './observe-accounting.mjs';
import {once} from './runtime/vendor/tools/beta-kit/sender.mjs';

process.umask(0o077);
const read=path=>readFileSync(path,'utf8');
const load=path=>JSON.parse(read(path));
const save=(path,data)=>writeFileSync(path,JSON.stringify(data),{mode:0o600});
const sha=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
const emit=row=>console.log(JSON.stringify(row));
const run=(...args)=>JSON.parse(execFileSync(process.execPath,args,{encoding:'utf8',stdio:'pipe',timeout:30000}));
const cli=resolve('release/cli.mjs'),instance=resolve('instance');
const operator=(action,...args)=>run('scripts/beta/operator.mjs',action,instance,...args);
let port=8443,kernelPort=8789,origin;
const identity=load('identity.json'),day=identity.mode==='day';
const rehearsal=identity.mode==='rehearsal',invited=identity.flow==='invitation-v1';
const step=day?60000:2000,count=day?1440:4;
const credentials=new Map();
const base='/monitor/api/businesses/demo-queue/test/';
let phase='init',server,ca,cookie,flow;
function check(ok){if(!ok)throw Error('check_failed');}

async function api(path,expected=200,body,{ref,bearer}={}){
  const data=body&&JSON.stringify(body);
  const headers={host:'localhost:'+port};
  if(bearer)headers.authorization='Bearer '+bearer;
  else{
    Object.assign(headers,{'sec-fetch-site':'same-origin','x-mily-request':'monitor'});
    if(cookie)headers.cookie=cookie;
    if(ref)headers['x-mily-session-ref']=ref;
    if(data)headers.origin=origin;
  }
  if(data)Object.assign(headers,{'content-type':'application/json','content-length':Buffer.byteLength(data)});
  return new Promise((yes,no)=>{
    const req=request({host:'127.0.0.1',port,path,ca,servername:'localhost',headers,agent:false,
      method:data?'POST':'GET',signal:AbortSignal.timeout(6000)},res=>{
      const chunks=[];
      res.on('error',no);
      res.on('data',part=>chunks.push(part));
      res.on('end',()=>{
        try{
          check(res.statusCode===expected&&/\bno-store\b/.test(res.headers['cache-control']));
          if(path==='/monitor/api/login')cookie=res.headers['set-cookie'][0].split(';')[0];
          yes(JSON.parse(Buffer.concat(chunks)));
        }catch(error){no(error);}
      });
    });
    req.on('error',no);
    req.end(data);
  });
}

async function freePort(){
  const listener=createServer().listen(0,'127.0.0.1');
  await event(listener,'listening');
  const number=listener.address().port;
  await new Promise(resolve=>listener.close(resolve));
  return number;
}

async function login(username){
  cookie=null;
  await api('/monitor/api/login',200,credentials.get(username));
  return (await api('/monitor/api/session')).sessionRef;
}

async function authorize(){
  phase='scope';
  cookie=null;
  await api(base+'resources',401);
  const ref=await login('operator');
  await api(base.replace('/test/','/staging/')+'resources',404);
  return ref;
}

async function setup(){
  if(rehearsal){
    check(invited&&identity.image===null&&process.getuid()!==0);
    port=await freePort();
    do{kernelPort=await freePort();}while(kernelPort===port);
  }else check(process.platform==='linux'&&process.getuid()===1000&&process.cwd()==='/tmp/run');
  origin='https://localhost:'+port;
  check(sha('release/release.json')===identity.release&&sha('product/manifest.json')===identity.manifest);
  check(sha('observe-accounting.mjs')===identity.accounting&&sha('guest.mjs')===identity.driver);
  const workerd=realpathSync(rehearsal?process.argv[2]:'/probe/node_modules/workerd/bin/workerd');
  const version=execFileSync(workerd,['--version'],{encoding:'utf8'}).trim();
  check(version==='workerd 2026-11-23'&&process.versions.node==='24.19.0');
  save('config.json',{node:process.execPath,workerd,origin,port,kernelPort,listenHost:'127.0.0.1'});
  for(const username of invited?['operator','reviewer','manager']:['operator']){
    const passwordHash=Buffer.from(await hashPassword(username,randomBytes(18).toString('hex'))).toString('hex');
    credentials.set(username,{username,passwordHash});
  }
  save('enroll.json',{accounts:[...credentials.values()],businesses:[],grants:[]});
  writeFileSync('test.cnf','[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost\nbasicConstraints=critical,CA:TRUE\n');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout','key.pem','-out','cert.pem',
    '-days','2','-config','test.cnf'],{stdio:'ignore'});
  ca=read('cert.pem');
  phase='provision';
  run(cli,'init',resolve('release'),instance,...['config.json','enroll.json','key.pem','cert.pem'].map(f=>resolve(f)));
  phase='register';
  operator('register',resolve('product.json'));
  const host=load('product/host.example.json');
  run(cli,'install-collector',instance,resolve('product/host.example.json'),resolve('host-key'));
  let approval;
  if(invited){
    const {invitationFlow}=await import('./observe-invitation.mjs');
    flow=invitationFlow({identity,api,login,authorize,operator,run,read,load,save,sha,phase:value=>{phase=value;}});
    flow.prepare();
  }else{
    phase='approve';
    approval=operator('approve',resolve('policy.json'),resolve('product/manifest.json'),
      resolve('keys/owner.pem'),resolve('business-key'));
    unlinkSync('keys/owner.pem');
  }
  phase='serve';
  server=spawn(process.execPath,[cli,'serve',instance],{stdio:['ignore','pipe','ignore','ipc']});
  const timer=setTimeout(()=>server.kill(),20000);
  try{
    const result=await Promise.race([event(server.stdout,'data'),event(server,'exit')]);
    const ready=JSON.parse(result[0]);
    check(ready.event==='ready'&&ready.identityAvailable===true&&ready.buildId===identity.build);
    server.stdout.resume();
  }finally{clearTimeout(timer);}
  if(invited)approval=await flow.issue();
  phase='install';
  const common={receiver:identity.receiver,environment:'test',project_key:'demo-queue',origin,caFile:resolve('cert.pem'),
    expires_at:approval.expiresAt};
  for(const kind of ['host','business']){
    const isHost=kind==='host';
    save(kind+'.json',{...common,kind,installation_id:isHost?host.id:approval.installationId,
      credentialFile:resolve(kind+'-key'),collector_sha256:sha(kind+'-key'),
      sourceFile:isHost?(rehearsal?resolve('host-source.json'):null):resolve('summary.json'),manifestFile:isHost?null:resolve('product/manifest.json'),
      manifest_sha256:isHost?null:identity.manifest,plan_revision:isHost?null:approval.planRevision});
    const manage=resolve('operator/manage.mjs'),folder=resolve(kind);
    check(run(manage,'install',resolve(kind+'.json'),folder).enabled===false);
    check(run(manage,'enable',folder).enabled===true);
  }
  if(invited&&day){
    // Allow a late first report so the last minute must cross the first term.
    phase='before_first_sample';
    await wait(Math.max(0,approval.expiresAt-86400000+75000-Date.now()));
  }
  await authorize();
  return approval;
}

function resources(){
  if(rehearsal)return {};
  const get=name=>read('/sys/fs/cgroup/'+name);
  const field=(file,key)=>Number(get(file).split('\n').find(l=>l.startsWith(key+' ')).split(' ')[1]);
  const disk=statfsSync('/tmp');
  return {memory:Number(get('memory.current')),peak:Number(get('memory.peak')),oom:field('memory.events','oom_kill'),
    cpuUs:field('cpu.stat','usage_usec'),tmpUsed:(disk.blocks-disk.bfree)*disk.bsize};
}

async function observe(approval){
  const job=load('product/job.sample.json'),ratio=load('product/ratio.sample.json');
  const start=Date.now(),mono=performance.now(),elapsed=()=>Math.floor(performance.now()-mono);
  let lastWall=start,lastElapsed=0;
  async function until(offset){
    // UTC controls the reporting slots. The VM's monotonic clock can drift
    // gradually, so check jumps per interval and both total durations at exit.
    for(;;){
      const now=Date.now(),time=elapsed(),left=start+offset-now;
      check(Math.abs((now-lastWall)-(time-lastElapsed))<=5000&&left>-step);
      if(left<=0){
        lastWall=now;
        lastElapsed=time;
        break;
      }
      await wait(left);
    }
  }
  const rotateAt=count/2;
  if(invited&&day)check(approval.expiresAt<start+step*(count-1));
  check(approval.expiresAt>start+step*(invited?rotateAt:count-1)+15000);
  emit({type:'start',...identity,arch:process.arch,start,expires:approval.expiresAt,
    ...(invited?{plan:approval.planRevision}:{})});
  let ratioAt,previousDay,points=0;
  const streams={};
  for(let i=0;i<count;i++){
    phase='clock';
    await until(i*step);
    let rotation;
    if(invited&&i===rotateAt)rotation=await flow.rotate(streams,i);
    else if(i&&i%(day?60:2)===0)await authorize();
    check(server.exitCode===null&&server.signalCode===null);
    const at=Date.now(),window=i%15===0;
    job.observed_at=job.last_heartbeat_at=at;
    const samples=[{id:'delivery_job',sample:job}];
    if(window){
      ratioAt=ratio.observed_at=at;
      ratio.window_end=start+i*step;
      ratio.window_start=ratio.window_end-900000;
      samples.push({id:'delivery_ratio',sample:ratio});
    }
    save('summary.json',samples);
    if(rehearsal)save('host-source.json',{observed_at:at,values:load('product/host.sample.json').values});
    const seq={};
    for(const kind of ['host','business']){
      phase=kind+'_send';
      const ack=await once(resolve(kind));
      if(!i)streams[kind]=ack.stream;
      check(ack.stream===streams[kind]&&ack.result==='stored'&&!ack.pending&&ack.lastReceipt.status==='stored');
      seq[kind]=ack.lastReceipt.sequence;
      check(seq[kind]===i+1);
    }
    phase='host_read';
    const host=await api(base+'host'),h=host.checks[0];
    check(host.checks.length===5&&host.checks.every(c=>c.reason==='fresh'&&Number.isFinite(c.value)&&
      c.receivedAt===h.receivedAt&&c.observedAt===h.observedAt&&c.observedAt>=at));
    phase='business_read';
    const [task,rate]=(await api(base+'resources')).checks;
    check(task.definitionId==='delivery_job'&&task.quality==='partial'&&task.observedAt===at&&task.value.lastHeartbeatAt===at);
    check(rate.definitionId==='delivery_ratio'&&rate.quality==='no_samples'&&rate.value===null&&rate.observedAt===ratioAt);
    if(window)check(rate.receivedAt===task.receivedAt);
    phase='quota';
    const utc=Math.floor(task.receivedAt/86400000);
    points=(utc===previousDay?points:0)+samples.length;
    previousDay=utc;
    const diagnostics=await api(base+'diagnostics');
    const hostStream=diagnostics.streams.find(s=>s.kind==='host');
    phase='inventory';
    const inventory=hostInventory(hostStream,i+1);
    phase='quota';
    check(hostStream.lastStoredAt===h.receivedAt&&
      diagnostics.extension.planRevision===approval.planRevision);
    // A read just across UTC midnight reports the next day's empty counter.
    check(diagnostics.extension.utcPoints.used===(Math.floor(diagnostics.evaluatedAt/86400000)>utc?0:points));
    phase='measure';
    const stats=resources(),end=Date.now();
    emit({type:'tick',i,at,seq,points,inventory,hostAt:h.observedAt,hostReceived:h.receivedAt,taskReceived:task.receivedAt,
      ratioAt,end,elapsed:elapsed(),...stats,...(rotation?{rotation}:{})});
    check((rehearsal||stats.oom===0)&&end<start+(i+1)*step);
  }
  phase='duration';
  await until(count*step);
  check(elapsed()>=count*step-5000);
  while(elapsed()<count*step)await wait(count*step-elapsed());
  const retired=invited?await flow.retire():null;
  phase='shutdown';
  const done=event(server,'exit');
  server.kill('SIGTERM');
  const timer=setTimeout(()=>server.kill('SIGKILL'),8000);
  try{check((await done)[0]===0);}finally{clearTimeout(timer);}
  check(sha('release/release.json')===identity.release);
  emit({type:'finish',end:Date.now(),elapsed:elapsed(),...resources(),...(retired?{retired}:{})});
}

try{
  await observe(await setup());
}catch{
  // Never log CLI output, credentials, headers, samples or arbitrary exception strings.
  emit({type:'failed',phase});
  server?.kill('SIGTERM');
  process.exitCode=1;
  setTimeout(()=>process.exit(1),8000).unref();
}
