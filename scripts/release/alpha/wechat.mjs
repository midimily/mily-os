// Original Mac, attended release only. No background jobs, arbitrary targets, SQL or agent API.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync,realpathSync,renameSync,rmdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {setTimeout as wait} from 'node:timers/promises';
import {root} from '../../lib/foundation.mjs';
import {auditDeliveries} from '../e045/peer.mjs';
import {localField,localPhases,latestReceipt} from '../e045/admission.mjs';
import {candidate,history,round,localTime,sameStartEstimate} from './round.mjs';
import {dayLabel,planLabel} from './page.mjs';
import {staged,currentSource} from './wechat-kit.mjs';
import {route,status,sourceBlocks} from './wechat-flow.mjs';
import {locate,probe,transfer,verifyDelivery} from './wechat-owner.mjs';
import {observe} from './wechat-watch.mjs';

process.umask(0o077);
const home=join(root,'.local/alpha'),kit=join(root,'artifacts/e047-platform');
const here=join(root,'scripts/release/alpha');
const later=join(root,'.local/e047');
const rerun='pnpm --silent platform:wechat run';
let peer,step='离线验证',armed=false,tracking=false;
const say=console.log;
// Local progress only. Never capture terminal I/O, grant identifiers or raw errors.
function progress(name,result='running'){
  step=name;
  if(!tracking)return;
  const tmp=join(home,'.wechat-stage-'+process.pid);
  try{
    writeFileSync(tmp,JSON.stringify({at:Date.now(),step,result})+'\n',{mode:0o600,flag:'wx'});
    renameSync(tmp,join(home,'wechat-stage.json'));
  }catch{/* Losing the local indicator must never delay an emergency stop. */}
}
function ssh(system,task){
  progress(system+' · '+task);
  say(step+'。出现 root@主机 的密码提示时，输入 '+system+' 服务器的 SSH 登录密码。');
}
function call(exe,args,quiet=false){
  const r=spawnSync(exe,args,{cwd:root,stdio:['inherit',quiet?'pipe':'inherit','inherit'],maxBuffer:65536});
  assert.equal(r.status,0);
  return r.stdout;
}
const python=(file,args=[],quiet=false)=>call('python3',['-I','-B',file,...args],quiet);
function verify(){
  const report=JSON.parse(python(join(here,'verify.py'),[],true));
  assert(report.verified&&report.release===candidate&&report.firstWindowMinutes===30);
}
function platform(action){
  assert(['publish','window-30'].includes(action));
  ssh('mily-os',action);
  verify();
  python(join(kit,'field.py'),[action]);
}
function read(){
  const prev=localField(),next=localField(later);
  if(next.b)assert.equal(next.b.release,candidate);
  const useNext=next.b&&next.b.observedAt>(prev.b?.observedAt??0);
  const field=useNext?next:prev;
  const now=Date.now();
  const report=round(currentSource(now),field,localPhases(),history(useNext?later:undefined),now);
  return {report,pilot:field.b?.pilot,action:route(report,now)};
}
function update(mode='refresh'){
  ssh('mily-os',mode);
  const before=read().report.receiver?.at??0;
  python(join(here,'field.py'),[mode]);
  const result=read();
  assert(result.report.receiver?.at>before);
  return result;
}
function hold(message){
  progress(step,'hold');
  say('暂缓 · '+message);
  process.exitCode=2;
}
async function agree(label,word){
  assert(process.stdin.isTTY&&process.stdout.isTTY);
  const prompt=createInterface({input:process.stdin,output:process.stdout});
  try{return await prompt.question(label+'\n确认请输入 '+word+'，回车跳过 > ')===word;}
  finally{prompt.close();process.stdin.pause();}
}
function readStatus(){
  ssh('vite-ai','定时器状态');
  return status(peer.send('status'));
}
function stop(){
  ssh('vite-ai','停发');
  peer.send('stop');
  const state=readStatus();
  assert(state.stopped);
  armed=false;
  say('vite-ai 单项定时器已停用。保留原队列和生产 v1。');
  return state;
}
async function prepare(previous){
  if(!previous){
    ssh('vite-ai','只读检查');
    say('核对 vite-ai。遇到压力即停，不访问业务接口。');
  }
  const {report:s,units}=previous??await peer.inspect();
  if(s.issues.includes('pressure'))return hold('vite-ai 已触发压力保护。等待自然低负载，勿连续重试。');
  say('vite-ai · 心跳',s.heartbeat,'· 请求数',s.sample?.requests??'未知','· P95 毫秒',s.sample?.p95ms??'未知',
    '· 5xx',s.sample?.errors??'未知','· 连接池日志覆盖',s.connectionPool.covered+'/9 分钟');
  const gaps=sourceBlocks(s).filter(k=>k!=='account_absent');
  if(gaps.includes('v1_receipts'))say('vite-ai 最近的基础采集记录缺失、过期、异常或无法确认现场条件。');
  if(gaps.includes('permissions'))say('专用账号已存在，权限或连接数待核对。请勿重建，请由数据库负责人核对原签名包的列权限。');
  if(gaps.includes('traffic_insufficient'))say('近九分钟缺少可用的真实请求或延时记录，未确认业务影响。');
  if(gaps.length)return hold('vite-ai 仍有待核项 '+gaps.join('、')+'。未安装或签发。');
  assert(units?.length===2);
  const install=units.every(x=>x==='absent');
  if(install){
    if(!await agree('仅在 vite-ai 已批准后安装 v1.8.1，保持定时器关闭。','INSTALL'))return hold('发送模块尚未安装。');
    ssh('vite-ai','安装');
    peer.send('install');
  }else if(!units.every(x=>x==='idle'))return hold('发送模块状态不一致，先核对已安装模块。');
  const state=readStatus();
  assert(state.stopped&&state.latest.state==='not_started');
  if(s.account==='absent'){
    progress('vite-ai · 专用账号确认');
    say('下面的 GRANTS 是操作确认词。批准后先登录 vite-ai，再输入 MySQL 管理员密码。');
    if(!await agree('仅限数据库负责人已批准创建专用只读账号、八列权限及单连接限制。','GRANTS'))
      return hold('未创建数据库账号。');
    ssh('vite-ai','专用权限配置');
    say('随后看到 Enter password: 时输入刚才只读复查用的 MySQL root 密码。');
    say('建账号和授权可能分别提示一次，两次使用同一个数据库管理密码。输入时不显示字符，输完按回车。');
    peer.send('configure-db');
  }else say('vite-ai 已确认专用账号、八列只读授权及单连接，不重复创建。');
  if(install||s.account==='absent'){
    ssh('vite-ai','变更后只读核对');
    say('发送配置已变更。自动核对一次新权限和定时器，不重复安装或建账。');
    const fresh=await peer.inspect();
    const unresolved=sourceBlocks(fresh.report);
    if(unresolved.length||!fresh.units?.every(x=>x==='idle'))
      return hold('vite-ai 配置后仍需核对 '+(unresolved.join('、')||'定时器')+'。不重复变更。');
  }
  return true;
}

async function trial(pilot,pem,chromium){
  progress('现行生产签名和在线计划');
  const receipt=locate(join(root,'.local/e045-owner'),pilot,pem,Date.now());
  verify();
  await probe(receipt,kit);
  const grant=receipt.approval;
  say('mily-os 生产单项清单 1.0.0 已认证，到期',localTime(grant.expiresAt),'UTC+8。');
  const before=readStatus();
  if(!before.stopped||before.latest.state!=='not_started'||pilot.lastReceivedMs!==null)
    return hold('已有发送活动，禁止覆盖。若仍在试运行，请先核实并按约定停发。');
  if(grant.expiresAt-Date.now()<=900000)return hold('剩余不足 15 分钟，不启动。');
  if(await agree('仅在双方已批准此 Mac 通过固定 SFTP 交接后继续。仅传 grant.json 和 collector-token，已有同名文件拒绝覆盖。已交接请回车。','TRANSFER')){
    ssh('vite-ai','首次凭据交接');
    transfer(receipt);
  }
  ssh('vite-ai','本机验签与授权摘要');
  const proof=peer.send('check');
  verifyDelivery(proof,receipt,Date.now());
  say('vite-ai 验签和权限通过。请准备好 vite-ai 原生维护终端。');
  if(!await agree('需双方已同意试运行、三轮或异常时停止该定时器，并由维护人全程在场。','TRIAL'))
    return hold('尚未启动。');
  verifyDelivery(proof,receipt,Date.now());
  progress('登录与三轮展示验证');
  const browser=await chromium.launch({channel:'chrome',headless:false,handleSIGINT:false,handleSIGTERM:false});
  const interrupt=()=>{void browser.close().catch(()=>{});};
  process.once('SIGINT',interrupt);
  process.once('SIGTERM',interrupt);
  try{
    const page=await browser.newPage({locale:'zh-CN',timezoneId:Intl.DateTimeFormat().resolvedOptions().timeZone});
    say('请等脚本确认生产页面后再按提示启用。');
    say('异常、中断或 SSH 不可用时在该终端执行 /usr/sbin/viteai-e039 stop 并查 status。');
    say('三轮完成、读取异常或临近到期均会尝试停发。请留意终端的密码提示。');
    armed=true;
    const evidence=await observe(page,grant,readStatus,stop,n=>progress(n?
      '公众号执行队列已展示 '+n+'/3':'vite-ai · 等待原生终端启用'));
    progress('本机脱敏验收');
    writeFileSync(join(home,'wechat-'+Date.now()+'.json'),JSON.stringify(evidence)+'\n',{flag:'wx',mode:0o600});
    say('已核对公众号执行队列三轮入库、展示及停发。序号',evidence.evidence.map(e=>e.sequence).join(' / '));
    say('任务最近成功仍未知。未授权常驻，未撤权。');
  }finally{
    process.off('SIGINT',interrupt);
    process.off('SIGTERM',interrupt);
    await browser.close();
  }
}

async function run(pem){
  // An interrupted configure-db can already have committed both statements.
  // Only read back privileges; a saved progress marker never authorizes a write.
  const previous=latestReceipt(home,/^wechat-stage\.json$/)?.value;
  const cached=read().report;
  const retrySource=cached.release===candidate&&cached.receipt.state==='absent'&&
    cached.receiver?.restored&&cached.source?.at>=cached.since&&cached.source.account==='present'&&
    (cached.source.recentV1?.lastThree===false||cached.source.sample?.requests===0);
  let inspected;
  if(retrySource||(['vite-ai · 专用权限配置','vite-ai · 只读检查'].includes(previous?.step)&&previous.result==='error')){
    ssh('vite-ai','权限恢复核对');
    say('从 vite-ai 上次未完成的步骤继续。只读核对账号和列权限，不重复配置。');
    inspected=await peer.inspect();
    const s=inspected.report;
    if(s.account!=='present'||s.issues.includes('permissions')||s.issues.includes('pressure'))
      return hold('未确认已授予正确权限，请核对数据库账号与资源压力。');
    if(sourceBlocks(s).length)return hold('vite-ai 仍待核实 '+sourceBlocks(s).join('、')+'。本轮无需登录 mily-os。');
    say('已核实 vite-ai 只读账号、八列权限及单连接。');
  }
  let state=update();
  const {frontend}=await import('../e033f/build.mjs');
  const {chromium}=frontend('playwright');
  say('mily-os',state.report.release,planLabel(state.report),'· 全天验收独立跟踪，不阻塞合并发布和限时首报。');
  if(state.action==='backup')state=update('backup');
  if(state.action==='refresh')state=update();
  if(state.action==='publish'){
    if(!await agree('已确认登录、容量、备份与回退安排？使用签名包合并升级 E047，mily-os 会短暂停写。','PUBLISH'))
      return hold('保留当前版本。');
    if(read().action!=='publish')state=update();
    assert.equal(state.action,'publish');
    platform('publish');
    state=update('backup');
    assert.equal(state.report.release,candidate);
  }
  // The backup observation is captured *before* sealing. Allow one ordinary
  // host/application cycle after switching; don't generate synthetic traffic.
  if(state.report.release===candidate&&state.report.receipt.state==='absent'&&
     state.report.receiver.restored&&(state.action==='refresh'||state.report.launchIssues.length)){
    const left=state.report.since+75000-Date.now();
    if(left>0){
      say('等待切换后的首个基础采集周期，约',Math.ceil(left/1000),'秒，随后只读更新一次。');
      await wait(left);
    }
    state=update();
  }
  if(state.action==='resume')return trial(state.pilot,pem,chromium);
  if(state.action==='steady')return hold('已有常驻登记，保持原计划。');
  if(state.report.release!==candidate||!['source','window','pressure','account','hold'].includes(state.action)||
     state.report.receipt.state!=='absent')
    return hold('mily-os · '+(state.report.launchIssues.join('、')||state.action)+'。保留现有状态，勿重复发布。');
  if(inspected&&(Date.now()-inspected.report.at>=180000||inspected.report.at<state.report.since))
    return hold('检查记录已过期或平台进程改变，本轮未签发。');
  if(!await prepare(inspected))return;
  const since=state.report.since;
  state=read();
  if(state.action==='refresh'||state.report.launchIssues.includes('fresh_pair'))state=update();
  if(!sameStartEstimate(state.report.since,since)||state.action!=='window')
    return hold('首报暂缓 · '+[state.action,...state.report.launchIssues,...sourceBlocks(state.report.source)].join('、'));
  const s=state.report.source;
  say('vite-ai 本轮自然请求',s.sample.requests,'· P95 毫秒',s.sample.p95ms??'无样本','· 5xx',s.sample.errors);
  if(s.issues.includes('v1_receipts'))
    say('vite-ai 最近三轮未全部确认。mily-os 当前两路入库均在有效期内，历史缺口留待常驻验收。');
  if(s.issues.includes('traffic_insufficient'))
    say('样本少，性能影响未知。仅在双方明确接受本次低流量试运行风险时继续，不能据此批准常驻。');
  say('请先备好 vite-ai 的原生维护终端。双方专项批准后，试运行只有 30 分钟，不自动续期。');
  platform('window-30');
  state=update();
  assert.equal(state.action,'resume');
  await trial(state.pilot,pem,chromium);
}

async function main(){
  const [mode='plan',...more]=process.argv.slice(2);
  assert(!more.length&&['plan','run','stop'].includes(mode));
  if(mode!=='plan')assert(process.stdin.isTTY&&process.stdout.isTTY);
  assert.equal(realpathSync(join(root,'.local')),join(root,'.local'));
  peer=staged(mode==='stop',progress);
  if(mode==='stop'){stop();return;}
  const {candidate:pem}=auditDeliveries();
  verify();
  peer.send('verify');
  await peer.inspect(true);
  say('签名包一致 · mily-os E047 · vite-ai v1.8.1 · 公众号执行队列 · 300 秒一次 · 每 UTC 日上限 320 点');
  if(mode==='plan'){
    const {report}=read();
    say('本机记录',report.release,planLabel(report),'· 全天独立验收，不阻塞首报 ·',dayLabel(report.day));
    say('vite-ai',report.source?.issues.includes('pressure')?'上次触发压力保护':'待现场确认');
    say('离线完成，无网络、变更或上报。维护人入口',rerun);
    return;
  }
  const lock=join(home,'.wechat-running');
  step='本机互斥锁';
  mkdirSync(lock,{mode:0o700});
  tracking=true;
  try{
    await run(pem);
    if(!process.exitCode)progress(step,'done');
  }
  catch(error){progress(step,'error');throw error;}
  finally{
    rmdirSync(lock);
    if(!armed)spawnSync(process.execPath,[join(here,'main.mjs')],{stdio:'ignore'});
  }
}
try{await main();}
catch{
  console.error('未完成 · '+step+'。先查状态，勿重复签发或覆盖文件。');
  if(armed)console.error('尚未确认停发。立即在 vite-ai 原生终端执行 /usr/sbin/viteai-e039 stop 并核对 status。');
  process.exitCode=1;
}finally{peer?.dispose();}
