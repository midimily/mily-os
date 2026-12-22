// Operator-only Mac flow. Never deployed as part of the monitoring service.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {existsSync,mkdtempSync,mkdirSync,readFileSync,renameSync,rmSync,rmdirSync,writeFileSync} from 'node:fs';
import {once} from 'node:events';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {root} from '../../lib/foundation.mjs';
import {candidate,accountRelease,cycleRelease,dashboardRelease} from './round.mjs';
import {localField} from '../e045/admission.mjs';
import {auditDeliveries} from '../e045/peer.mjs';
import {staged} from './wechat-kit.mjs';
import {renewed,findSigned,probeRenewal,verifyDelivery} from './wechat-owner.mjs';
import {status,trialMs} from './wechat-flow.mjs';

const kit=join(root,'artifacts/e047-platform'),here=join(root,'scripts/release/alpha');
const home=join(root,'.local/alpha'),owners=join(root,'.local/e045-owner');
const names=['collector-token','grant.json'];
const lifetime=30*86400000;
const python=(name,args=[])=>execFileSync('python3',['-I','-B',join(here,name+'.py'),...args],
  {cwd:root,stdio:['inherit','inherit','inherit']});
const file=join(home,'steady-stage.json');
let step='核对离线签名';
function stage(label,state='running'){
  step=label;
  const tmp=file+'.'+process.pid;
  writeFileSync(tmp,JSON.stringify({at:Date.now(),step,state})+'\n',{flag:'wx',mode:0o600});
  renameSync(tmp,file);
  console.log(label);
}
export function validate(b,now){
  assert([candidate,accountRelease,cycleRelease,dashboardRelease].includes(b.release)&&b.scope==='vite-ai/production'&&b.observedAt<=now+5000&&now-b.observedAt<900000);
  const p=b.pilot;
  assert(p.revision==='1.0.0'&&p.used+p.remaining===320&&p.issuedAt<=p.committedAt&&p.committedAt<=b.observedAt);
  if(p.generation===1){
    assert(p.state==='expired'&&p.expiresAt-p.issuedAt===trialMs&&p.expiresAt<=b.observedAt&&
      Number.isSafeInteger(p.lastReceivedMs)&&p.committedAt<=p.lastReceivedMs&&p.lastReceivedMs<p.expiresAt);
    for(const k of ['host','application'])assert(b.streams[k].ageSeconds>=0&&b.streams[k].ageSeconds<180);
  }else assert(Number.isSafeInteger(p.generation)&&p.generation>=2&&p.state==='configured'&&p.expiresAt-p.issuedAt===lifetime&&p.expiresAt>now);
  return p;
}
export function checkStop(s,p){
  const a=s.latest;
  assert(s.stopped&&a.halt===null&&a.queued===0&&a.failures===0&&a.sqlFailures===0&&a.ack==='stored'&&
    a.ackSeq>=3&&Number.isSafeInteger(a.ackMs)&&a.ackMs>=p.committedAt&&a.ackMs<p.expiresAt&&
    Math.abs(a.ackMs-p.lastReceivedMs)<15000);
}
function sftp(dir,commands){
  execFileSync('/usr/bin/sftp',['-F','/dev/null','-oBatchMode=no','-oStrictHostKeyChecking=yes',
    '-oClearAllForwardings=yes','-oForwardAgent=no','-oControlPath=none','-oConnectTimeout=12',
    '-oNumberOfPasswordPrompts=1','-b','-','root@119.29.100.138'],{cwd:dir,
    input:['cd /etc/viteai-e039',...commands,'bye',''].join('\n'),stdio:['pipe','ignore','inherit'],timeout:120000});
}
export function replacement(installed,previous,next){
  // Only the exact stopped generation, or a half-completed renewal, can be resumed.
  return names.filter(name=>{
    if(installed(name).equals(next(name)))return false;
    assert(installed(name).equals(previous(name)));
    return true;
  });
}
function rotateFiles(previous,next){
  const dir=mkdtempSync(join(home,'.check-'));
  let todo;
  try{
    stage('vite-ai · SFTP 核对在用授权，请输入 vite-ai 服务器密码');
    sftp(dir,names.map(n=>'get '+n));
    const files=d=>n=>readFileSync(join(d,n));
    todo=replacement(files(dir),files(previous.dir),files(next.dir));
  }finally{rmSync(dir,{recursive:true,force:true});}
  if(!todo.length)return;
  assert(next.approval.expiresAt>Date.now()+trialMs);
  const tmp='.rotate-'+randomBytes(16).toString('hex');
  stage('vite-ai · 同计划更换授权，请输入 vite-ai 服务器密码');
  // Both new files are staged before either rename. Sender stays disabled and its outbox is untouched.
  sftp(next.dir,['mkdir '+tmp,'chmod 700 '+tmp,
    ...todo.flatMap(n=>['put -p '+n+' '+tmp+'/'+n,'chmod 600 '+tmp+'/'+n]),
    ...todo.map(n=>'rename '+tmp+'/'+n+' '+n),'rmdir '+tmp]);
}
function recent(){
  const rows=[candidate,accountRelease,cycleRelease,dashboardRelease].map(id=>localField(join(root,'.local',id.slice(0,4))).b);
  return rows.filter(Boolean).sort((a,b)=>b.observedAt-a.observedAt)[0];
}
function refresh(){
  stage('mily-os · 只读确认生产登记，请输入 mily-os 服务器密码');
  const start=Date.now();
  python('field',['refresh']);
  const b=recent();
  assert(b?.observedAt>=start-10000);
  return b;
}
async function rotate(id){
  const result=spawn('python3',['-I','-B',join(here,'rotate.py')],{stdio:['inherit','inherit','inherit','pipe']});
  const end=once(result,'close');
  result.stdio[3].end(id);
  assert.equal((await end)[0],0);
}
export function pairedReceipt(b,s,now){
  const p=validate(b,now);
  assert(s.active&&p.generation>=2);
  const a=s.latest;
  assert(['stored','duplicate'].includes(a.ack)&&Number.isSafeInteger(a.ackSeq)&&a.ackSeq>3&&
    a.queued===0&&a.failures===0&&a.sqlFailures===0&&a.halt===null&&
    [p.lastReceivedMs,a.ackMs,a.observedMs].every(Number.isSafeInteger)&&
    a.observedMs>=p.committedAt&&a.ackMs>=a.observedMs&&a.ackMs<p.expiresAt&&
    p.lastReceivedMs>=p.committedAt&&p.lastReceivedMs<=b.observedAt&&p.lastReceivedMs<p.expiresAt&&
    Math.abs(a.ackMs-p.lastReceivedMs)<15000&&a.ackMs<=now+5000&&now-a.ackMs<600000&&now-a.observedMs<600000);
  return {at:now,scope:b.scope,release:b.release,metric:'wechat-execution',generation:p.generation,
    expiresAt:p.expiresAt,sequence:a.ackSeq,observedAt:a.observedMs,receivedAt:p.lastReceivedMs,
    acknowledgedAt:a.ackMs,queued:0,timer:'active',productionHealth:'unknown'};
}
function verifyPair(b,s){
  if(!s.active){
    stage('vite-ai 定时器已停，请在原生终端执行 /usr/sbin/viteai-e039 enable 并确认。','stopped');
    process.exitCode=2;return;
  }
  const a=s.latest;
  if(!(a.ackMs>=b.pilot.committedAt)){
    const pressure=s.events.at(-1)?.event==='pressure';
    stage('vite-ai 定时器已启用，尚未取得新授权回执。'+(pressure?'最近一次触发压力保护，请等自然下一轮。':'请核对接收时间和发送状态。'),'pending');
    process.exitCode=2;return;
  }
  const pair=pairedReceipt(b,s,Date.now());
  writeFileSync(join(home,'steady-'+pair.at+'.json'),JSON.stringify(pair)+'\n',{mode:0o600,flag:'wx'});
  stage('mily-os 与 vite-ai 已核对新回执，序号 '+pair.sequence+'，待发 0。','verified');
}
async function run(){
  const mode=process.argv[2]??'plan';
  assert(['plan','run','resume','probe','verify'].includes(mode)&&process.argv.length<=3);
  const pem=auditDeliveries().candidate;
  const peer=staged();
  let lock;
  try{
    peer.send('verify');
    const resume=mode==='resume'||mode==='probe';
    if(mode!=='plan'&&mode!=='probe'){
      assert(process.stdin.isTTY&&process.stdout.isTTY);
      const mutex=join(home,'.wechat-running');
      mkdirSync(mutex,{mode:0o700});lock=mutex;
    }
    let b=recent();
    if(!resume&&mode!=='plan'&&(mode==='verify'||existsSync(join(home,'steady-before.json'))||!b||Date.now()-b.observedAt>=600000||b.pilot.generation!==1))b=refresh();
    let p=resume?null:validate(b,Date.now());
    if(mode==='verify'){
      stage('vite-ai · 只读核实定时器与发送回执，请输入 vite-ai 服务器密码');
      verifyPair(b,status(peer.send('status')));return;
    }
    const prior=p?.generation===1?p:JSON.parse(readFileSync(join(home,'steady-before.json')));
    assert(prior.generation===1&&prior.state==='expired'&&prior.expiresAt-prior.issuedAt===trialMs);
    const old=findSigned(owners,prior,pem);
    const pending=resume?renewed(owners,old,pem,Date.now()):null;
    if(resume){
      await probeRenewal(old,pending,kit);
      console.log('mily-os 生产计划 1.0.0 已确认，旧身份已拒绝。未执行签发。');
      if(mode==='probe')return;
    }
    if(mode==='plan'){console.log('离线核对完成，公众号队列 1.0.0 · 现有授权代次',p.generation);return;}
    stage('vite-ai · 只读检查定时器和发送回执，请输入 vite-ai 服务器密码');
    const s=status(peer.send('status'));
    if(resume&&s.active){
      stage('vite-ai 已在运行，不覆盖凭据。请只读核对新一轮回执。','active');
      return;
    }
    if(s.active){verifyPair(b,s);return;}
    checkStop(s,prior);
    if(!resume&&p.generation===1){
      assert(Date.now()-b.observedAt<900000);
      writeFileSync(join(home,'steady-before.json'),JSON.stringify(prior),{mode:0o600});
      stage('mily-os · 确认两方同意 30 天轮换，按提示输入确认文字和 mily-os 服务器密码');
      await rotate(old.id);
      b=refresh();p=validate(b,Date.now());
      assert.equal(p.generation,2);
    }
    stage('mily-os · 核验新计划与旧凭据拒绝');
    const next=pending??findSigned(owners,p,pem);
    if(!resume)await probeRenewal(old,next,kit);
    rotateFiles(old,next);
    stage('vite-ai · 验签和最小权限核对，请输入 vite-ai 服务器密码');
    verifyDelivery(peer.send('check'),next,Date.now());
    stage('已交接 · 请在 vite-ai 原生终端执行 /usr/sbin/viteai-e039 enable','delivered');
    console.log('请确认公众号执行开关已开、没有其他写入者，再输入 ENABLE vite-ai-production-e039。');
    console.log('保持现有资源保护。新回执后可运行 pnpm --silent platform:steady verify。');
  }catch(e){
    if(lock)stage(step,'unconfirmed');
    throw e;
  }finally{if(lock)rmdirSync(lock);peer.dispose();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  process.umask(0o077);
  try{await run();}catch{console.error('尚未完成 · '+step+'。请先只读刷新，勿重复签发。');process.exitCode=2;}
}
