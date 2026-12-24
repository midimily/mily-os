import {profileGroups} from './product.mjs';
import {advice as cycleAdvice} from '../platform/cycle.mjs';
import {displayRollout} from './release-panel.js';
import {notification} from './resource-panel.js';

const names={cpu:'CPU',memory:'内存',disk:'根分区',inode:'Inode',uptime:'运行时长',
  service:'主服务进程',live:'存活探测 live',ready:'就绪探测 ready',
  'task-heartbeat':'任务心跳','task-success':'最近成功','task-backlog':'积压数量','task-oldest':'最长等待'};
const labels={pass:'通过',fail:'失败',fresh:'证据完整',missing:'无观测',invalid:'无有效值',expired:'已过期',
  clock_skew:'时间异常',not_configured:'未启用',unsupported:'未适配',not_found:'找不到来源',
  permission:'无读取权限',unavailable:'来源不可用',timeout:'采集超时',redirect:'发生跳转',
  http_status:'HTTP 异常',too_large:'响应超限',not_connected:'未登记',revoked:'授权已撤销',
  not_adapted:'未适配',enabled:'已登记',partial:'部分有效',no_samples:'零样本',
  awaiting_first:'等待首报',overdue:'首报超时',empty_sample:'样本缺值'};
const time=n=>Number.isSafeInteger(n)?new Date(n).toLocaleString('zh-CN',{hour12:false,month:'2-digit',
  day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}):'暂无';
function node(tag,cls,text) {
  const el=document.createElement(tag);
  if(cls)el.className=cls;
  if(text!==undefined)el.textContent=text;
  return el;
}
function row(title,value,cls) {
  const el=node('div','metric');
  el.append(node('dt',null,title),node('dd',cls,value));
  return el;
}
function heading(title,info,cls='unknown') {
  const h=node('div','line');
  h.append(node('h2',null,title),node('span','count '+cls,info));
  return h;
}
export function diagnosis(c) {
  if(c.reason==='fresh')return c.status;
  if(['clock_skew','expired'].includes(c.reason))return c.reason;
  return c.sourceReason&&c.sourceReason!=='ok'?c.sourceReason:c.reason;
}
export function guidance(stream) {
  if(stream.state==='not_connected')return '未登记。请先核对安装身份和环境。';
  if(stream.state==='revoked')return '已撤销。请由授权人确认是否需要恢复。';
  if(stream.state==='not_adapted')return '未适配。请核对主服务与任务清单。';
  if(!stream.lastStoredAt)return '没有入库记录。请核对采集调度、出站 HTTPS 和接收回执。';
  const lines=[],checks=stream.checks;
  const failed=checks.filter(c=>c.status==='fail');
  if(failed.length)lines.push(failed.map(c=>names[c.checkId]).join('、')+'失败，请核对原始证据。');
  if(checks.some(c=>c.reason==='clock_skew'))lines.push('时间异常，请核对两端时钟。');
  if(checks.some(c=>c.reason==='expired'))lines.push('证据过期，请核对采集调度和积压。');
  if(stream.lastStoredAt>stream.receivedAt)lines.push('后续有入库，尚未更新所选观测。');
  const off=checks.filter(c=>diagnosis(c)==='not_configured');
  const probes=off.filter(c=>!c.checkId.startsWith('task-'));
  if(probes.length)lines.push(probes.map(c=>names[c.checkId]).join('、')+' 未启用。');
  if(off.length>probes.length)lines.push('任务摘要未接入，'+(off.length-probes.length)+' 项未知。');
  if(checks.some(c=>c.reason!=='fresh'&&!['expired','clock_skew','not_configured'].includes(diagnosis(c))))
    lines.push('存在缺值或采集错误，请展开逐项核对。');

  return lines.join('')||'检查证据齐全。';
}
function rejection(card,info) {
  if(!info)return;
  const reason={400:'格式或字段',403:'授权范围',409:'版本或序列冲突',413:'批次大小',429:'频率或额度',503:'接收服务或容量'};
  card.append(node('p','diag-reject','最近拒绝 '+time(info.at)+' · HTTP '+info.status+' · 请核对'+
    (reason[info.status]??'上报回执')));
}
function proof(item) {
  return node('p','caption','观测 '+time(item.observedAt)+' · 该样本入库 '+time(item.receivedAt)+
    ' · 到期 '+time(item.expiresAt)+(item.evidenceId?' · 证据 '+item.evidenceId:''));
}
function streamCard(s) {
  const card=node('article','card diag-stream');
  const fresh=s.checks.filter(c=>c.reason==='fresh').length,errors=s.checks.some(c=>c.status==='fail');
  const stats=node('dl','diag-times');
  stats.append(row('最近入库',time(s.lastStoredAt)),row('选用观测',time(s.observedAt)),
    row('保留记录',s.rows??'未知'));
  card.append(heading(s.kind==='host'?'主机资源':'主服务与任务',
    labels[s.state]+' · '+fresh+'/'+s.checks.length+' 有效',errors?'fail':fresh===s.checks.length?'pass':'unknown'),
    stats,node('p','diag-action'+(errors?' fail':''),guidance(s)));
  if(s.archive)card.append(node('p','caption','热数据 '+s.rows+' 条 · 归档 '+s.archive.blocks+' 份，共 '+
    s.archive.archived+' 条 · 已清理 '+s.archive.pruned+' 条'));
  rejection(card,s.lastRejection);
  const details=node('details');
  details.dataset.key=s.kind;
  details.append(node('summary',null,'逐项证据与有效期'));
  for(const c of s.checks) {
    const line=node('dl','diag-item');
    line.append(row(names[c.checkId],labels[diagnosis(c)]??'未知',c.status));
    details.append(line,proof(c));
  }
  card.append(details);
  return card;
}
function extensionCard(x,environment) {
  const card=node('article','card diag-wide');
  card.append(heading('业务接入计划',x?'独立统计':'暂无可见计划'));
  if(!x) {
    card.append(node('p','explanation','请核对清单、授权范围和有效期。'));
    return card;
  }
  if(x.utcPoints) {
    const q=x.utcPoints;
    if(x.plan) {
      const p=x.plan,plan=node('section','diag-plan');
      const title=node('div','line');
      title.append(node('strong',null,'生效清单 '+p.revision),node('span','count',environment));
      const stats=node('dl','diag-times');
      stats.append(row('获准序列',p.series+' / '+p.seriesLimit),row('计划点数 / 日',p.dailyPoints.toLocaleString('zh-CN')),
        row('计划余量 / 日',(q.limit-p.dailyPoints).toLocaleString('zh-CN')));
      const evidence=node('details');
      evidence.dataset.key='plan';
      evidence.append(node('summary',null,'变更明细与版本核对'),
        node('p','caption','清单 SHA-256 '+p.manifestSha256),node('p','caption','计划 '+x.planRevision));
      for(const [label,items] of [['新增',p.added],['修改',p.changed]])
        if(items.length)evidence.append(node('p','caption',label+' · '+items.join('、')));
      plan.append(title,stats,node('p','caption','生效 '+time(p.activatedAt)+' · 当前读取授权截止 '+time(x.authorizationExpiresAt)),evidence);
      card.append(plan);
    }
    card.append(node('p','explanation','本计划最近入库 '+time(x.lastStoredAt)+' · 安装今日用量（UTC） '+
      (q.used===null?'未知，请核对时钟':q.used+' / '+q.limit+' 点，剩余 '+q.remaining+' 点')+
      (q.remaining===0?'。额度已用尽，请检查补传与周期。':'')));
    if(!x.plan)card.append(node('p','caption','计划 '+x.planRevision));
    rejection(card,x.lastRejection);
  }
  if(!x.series.length)card.append(node('p','caption','当前计划没有可见序列。'));
  for(const c of x.series) {
    const line=node('dl','diag-item');
    line.append(row(c.name+' · '+c.resourceKey+' / '+c.definitionId+' v'+c.definitionVersion,
      labels[c.state]??'未知',c.state==='fresh'?'pass':'unknown'));
    const dims=Object.entries(c.dimensions).map(([k,v])=>k+' = '+v);
    const detail=node('details','series-proof');
    detail.dataset.key=JSON.stringify([c.resourceKey,c.definitionId,c.definitionVersion,dims]);
    const title=node('summary');
    title.append(node('span',null,c.name),node('span','count',labels[c.state]??'未知'));
    detail.append(title,line,node('p','caption',[c.template,...dims,'首报期限 '+time(c.firstDueAt)].join(' · ')),proof(c));
    card.append(detail);
  }
  return card;
}
const advice={
  pulse:['平台自检缺少按期提交的证据','核对平台自检时间与存储压力。先排查观测中断，再判断业务是否异常。'],
  source:['采集来源不可用','核对当前环境的安装登记、授权与适配状态。'],
  service_failure:['主服务检查失败','先核对失败项的时间与证据，再对照主服务进程和探测结果。'],
  host_failure:['主机资源检查失败','对照历史趋势和对应阈值，确认资源压力是否持续。'],
  task_failure:['关键任务检查失败','按任务心跳、最近成功和积压情况核对执行进度。'],
  clock:['观测时间异常','核对采集机和平台的时钟。时间异常的记录不能证明当前状态。'],
  expired:['观测已过期','对照观测和入库时间，检查采集调度与队列。补传旧记录不会延长有效期。'],
  absent:['缺少上报记录','核对采集端双路回执、当前安装身份和最近入库时间。'],
  unknown:['采集结果未知','展开证据查看缺失原因，确认采集权限与来源可用性。'],
  task_off:['关键任务摘要尚未接入','先由项目侧核对摘要的生成成本和时效。没有摘要时，无法判断任务是否成功。'],
  probe_off:['主服务探测未启用','核对本地探测的成本与启用条件。进程运行和存活探测都不能代替就绪检查。'],
  quota:['扩展指标日配额已用尽','核对采集周期、重试和补传数量。日配额在 UTC 零点更新。'],
  extension:['扩展指标缺少完整观测','核对对应序列的计划版本、首报期限、样本数和有效期。']
};
function displayInsights(root,data){
  const {mode,findings}=data.diagnosis;
  if(mode!=='local')throw Error('unknown_mode');
  const title=node('section','card diag-wide');
  const intro=heading('本地检查',findings.length+' 条建议');
  intro.append(node('span','caption',data.coverage.applicable?'基础检查 '+data.coverage.fresh+' / '+data.coverage.applicable+' 有效':'主机未接入'));
  title.append(intro);
  if(Object.hasOwn(data.platform,'analysis')){
    const result=data.platform.analysis;
    const section=node('section','cycle');
    const messages={ranked:'分析已完成',limit:'可用额度不足，已暂停',key:'密钥待核对',pending:'费用待核对，已暂停',
      invalid:'模型输出未通过校验',stale:'分析记录已过期'};
    section.append(heading('OpenAI · 每 5 分钟分析',messages[result?.state]??'暂无分析记录',result?.state==='ranked'?'pass':'unknown'));
    if(result?.state==='ranked'){
      const list=node('ol','cycle-list');
      for(const code of result.priority)list.append(node('li',null,cycleAdvice[code]));
      section.append(list);
    }
    section.append(node('p','caption',result?'分析时点 '+time(result.at)+' · 仅排序，不执行操作':
      '请核对定时器、密钥和授权。'));
    title.prepend(section);
    const bot=notification(data);
    const notify=node('div','notify');
    notify.append(heading('企微机器人自动通知',bot?labels[bot.quality]??'未知':'尚未接入'));
    intro.before(notify);
    if(bot?.value)notify.append(node('p','explanation','实际投递率 '+(100*bot.value.ratio).toFixed(2)+'% · 成功 '+(bot.value.total-bot.value.failed-bot.value.unknown)+
      ' · 失败 '+bot.value.failed+' · 未知 '+bot.value.unknown+' · 窗口结束 '+time(bot.value.windowEnd)));
    else notify.append(node('p','caption','没有样本时不计算投递率。'));
  }else{
    intro.append(node('span','caption','本地规则未调用 OpenAI'));
  }
  const open=new Set([...root.querySelectorAll('details[open]')].map(d=>d.dataset.key));
  const cards=findings.map(({priority,code,refs})=>{
    const [subject,action]=advice[code],card=node('article','card insight');
    const proofs=refs.map(ref=>code==='extension'?data.extension.series[ref]:
      data.streams.flatMap(s=>s.checks).find(c=>c.checkId===ref));
    const labelsForRefs=refs.map((ref,i)=>code==='extension'?proofs[i].name:
      ({host:'主机资源',application:'主服务与任务'}[ref]??names[ref]));
    card.append(heading(subject,['','优先核查','核对证据','补充接入'][priority],priority===1?'fail':'unknown'));
    if(refs.length)card.append(node('p','caption',labelsForRefs.join(' · ')));
    if(proofs.some(Boolean)){
      const details=node('details');
      details.dataset.key=code+'-'+refs.join('-');
      details.open=open.has(details.dataset.key);
      details.append(node('summary',null,'建议与依据'),node('p','explanation',action));
      proofs.forEach((c,i)=>{
        details.append(node('p','caption',labelsForRefs[i]+' · '+(labels[c.state??diagnosis(c)]??'未知')),proof(c));
      });
      card.append(details);
    }else if(code==='pulse')card.append(node('p','caption','最近自检提交 '+time(data.platform.pulse.committedAt)));
    else if(code==='quota')card.append(node('p','caption','已用 '+data.extension.utcPoints.used+' 点'));
    else card.append(node('p','caption',labels[data.streams.find(s=>s.kind===refs[0]).state]??'状态未知'));
    if(!proofs.some(Boolean))card.append(node('p','explanation',action));
    return card;
  });
  if(!cards.length)title.append(node('p','explanation','当前可见证据未触发诊断规则。未覆盖的业务结果仍然未知。'));
  root.replaceChildren(title,...cards,node('p','fineprint','更新于 '+time(data.evaluatedAt)+' · 每分钟刷新'));
}

function display(root,data) {
  const open=new Set([...root.querySelectorAll('details[open]')].map(el=>el.dataset.key));
  const {health,coverage,streams,platform:{pulse,archive}}=data;
  const head=node('section','card diag-wide diag-head');
  const title={healthy:'基线正常',unknown:'健康未知',degraded:'存在异常',unavailable:'主服务异常'}[health]??'健康未知';
  head.append(heading('基础采集',title,health==='healthy'?'pass':coverage.failed?'fail':'unknown'),
    node('p','explanation',coverage.applicable?'基线 '+coverage.fresh+' / '+coverage.applicable+' 有效 · '+coverage.failed+' 项失败 · '+coverage.expired+
    ' 项过期。':'主机未接入，业务指标按独立计划核对。'));
  const system=node('article','card diag-wide');
  const state={ready:'按期提交',degraded:'存在压力',unavailable:'提交异常或过期',unknown:'未采集'};
  system.append(heading('平台自检',state[pulse.status]??'未知',pulse.status==='ready'?'pass':'unknown'),
    node('p','explanation','最近提交 '+time(pulse.committedAt)+(streams.some(s=>s.archive)?
      ' · 归档数量见各采集项':' · 本业务滚动归档 '+(archive?archive.files+' 份':'未采集'))),
    node('p','caption','进程自检每 30 秒一次，90 秒过期。归档恢复需单独验证。'));
  root.replaceChildren(head,...streams.map(streamCard),extensionCard(data.extension,data.scope.environment),system,
    node('p','fineprint','评估于 '+time(data.evaluatedAt)+' · 仅显示本次启动后已认证的拒绝记录'));
  for(const detail of root.querySelectorAll('details'))detail.open=open.has(detail.dataset.key);
}

// Expire the whole projection at the first boundary, even with a request in flight.
export function deadlines(data,b,robotOnly=false) {
  const {scope,evaluatedAt:now,authorizationExpiresAt:until,streams,extension,platform}=data;
  const expected=b.baseProfile==='none'?[]:b.baseProfile==='host'?['host']:['host','application'];
  if(scope?.businessId!==b.id||scope.environment!==b.environment||!Number.isSafeInteger(now)||
    !Number.isSafeInteger(until)||until<=now||streams.length!==expected.length||
    streams.some((s,i)=>s.kind!==expected[i])||(extension&&b.resourceMetrics!==true))throw Error('invalid_scope');
  const checks=streams.flatMap(s=>s.checks);
  if(checks.map(c=>c.checkId).join()!==Object.values(profileGroups(b.baseProfile)).flat().join())throw Error('invalid_checks');
  const limits=[until];
  if(platform.robot&&(b.platformUsage!==true||!extension?.planRevision))throw Error('invalid_scope');
  if(robotOnly){
    const robot=notification(data);
    if(extension)limits.push(extension.authorizationExpiresAt);
    if(robot?.expiresAt>now)limits.push(robot.expiresAt);
    if(limits.some(t=>!Number.isSafeInteger(t)||t<=now))throw Error('expired');
    return Math.min(...limits)-now;
  }
  if(platform.analysis?.expiresAt)limits.push(platform.analysis.expiresAt);
  if(platform.robot?.expiresAt>now)limits.push(platform.robot.expiresAt);
  if(extension) {
    limits.push(extension.authorizationExpiresAt);
    if(extension.utcPoints)limits.push((Math.floor(now/86400000)+1)*86400000);
    for(const c of extension.series) {
      if(c.state==='awaiting_first')limits.push(c.firstDueAt);
      if(['fresh','partial','no_samples','empty_sample'].includes(c.state))limits.push(c.expiresAt);
    }
  }
  if(['ready','degraded'].includes(platform.pulse.status))limits.push(platform.pulse.expiresAt);
  for(const c of checks)if(c.reason==='fresh')limits.push(c.expiresAt);
  if(limits.some(t=>!Number.isSafeInteger(t)||t<=now))throw Error('expired');
  return Math.min(...limits)-now;
}
export function watchDiagnostics(root,b,request,denied,insights=false,rollout=false,compact) {
  let stopped=false,poll,expiry;
  const controller=new AbortController();
  root.textContent='正在读取接入记录…';
  async function update() {
    const start=performance.now(),wall=Date.now();
    let delay=60000;
    try {
      const data=await request(controller.signal);
      if(stopped)return;
      const left=deadlines(data,b,!!compact)-Math.ceil(Math.max(performance.now()-start,Date.now()-wall));
      if(!Number.isSafeInteger(left)||left<=0)throw Error('expired');
      clearTimeout(expiry);
      (compact??(rollout?displayRollout:insights?displayInsights:display))(root,data);
      expiry=setTimeout(()=>{if(!stopped)root.textContent='证据或授权已到期，正在重新核对…';},Math.min(left,2147483647));
      delay=Math.min(delay,Math.max(1000,left));
    } catch(error) {
      if(stopped)return;
      clearTimeout(expiry);
      if([401,403,404,409].includes(error.status)){denied();return;}
      root.textContent=compact?'企微机器人指标暂不可用':'诊断暂不可用，请稍后刷新。';
    }
    if(!stopped)poll=setTimeout(update,delay);
  }
  void update();
  return ()=>{stopped=true;controller.abort();clearTimeout(poll);clearTimeout(expiry);root.replaceChildren();};
}
