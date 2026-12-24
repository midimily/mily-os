import {icon} from './icons.js';
import {minuteHistory,showHistory} from './heartbeat.js';
import {evaluateProduct,groups} from './product.mjs';

const titles = {host:'主机资源',service:'服务心跳',task:'关键任务'};
export const labels = {
  cpu:'CPU 使用率',memory:'内存使用率',disk:'根分区使用率',inode:'Inode 使用率',uptime:'运行时长',
  service:'服务进程',live:'存活探测 · live',ready:'就绪探测 · ready',
  'task-heartbeat':'最近心跳','task-success':'最近成功','task-backlog':'积压数量','task-oldest':'最久等待'
};
const sources = {not_configured:'未启用',permission:'采集权限不足',not_found:'未找到来源',
  unavailable:'来源不可用',unsupported:'当前不支持',timeout:'读取超时',invalid:'数据无效',
  http_status:'HTTP 异常',redirect:'意外跳转',too_large:'响应过大'};
const health = {healthy:'已检查项正常',degraded:'存在异常',unavailable:'主服务异常',unknown:'健康未知'};
const state = {not_connected:'未接入',revoked:'已撤销',enabled:'已登记',not_adapted:'未适配'};
const date = new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
const when = ms => ms == null ? '暂无' : date.format(ms);

function element(tag, className, content) {
  const el = document.createElement(tag);
  el.className = className;
  if (content != null) el.textContent = content;
  return el;
}

export function reading(c) {
  if (c.reason === 'expired') return '已过期';
  if (c.reason === 'clock_skew') return '时钟偏差';
  if (c.checkId.startsWith('task-') && c.sourceReason==='not_configured') return '摘要未接入';
  if (c.value==='unknown')return '未知';
  if (c.reason !== 'fresh') return sources[c.sourceReason] ?? (c.reason === 'missing' ? '暂无数据' : '数据无效');
  if (c.status === 'fail' && c.sourceReason === 'http_status') return 'HTTP 异常';
  switch (c.checkId) {
    case 'uptime': {
      const hours = Math.floor(c.value / 3600);
      return hours >= 24 ? `${Math.floor(hours/24)} 天 ${hours%24} 时` : `${hours} 时 ${Math.floor(c.value%3600/60)} 分`;
    }
    case 'task-heartbeat': case 'task-success': return when(c.value);
    case 'task-backlog': return `${c.value} 条`;
    case 'task-oldest': return `${c.value} 秒`;
    case 'service': return c.status === 'pass' ? '运行中' : '未运行';
    case 'live': case 'ready': return c.status === 'pass' ? '通过' : '失败';
    default: return (100*c.value).toFixed(1)+'%';
  }
}

function explain(view) {
  const {source,coverage,checks} = view;
  if (source.state === 'not_connected') return '当前环境尚未登记采集端。';
  if (source.state === 'revoked') return '采集授权已撤销，旧样本已隐藏。';
  const messages = [];
  const failures = checks.filter(c=>c.status === 'fail').map(c=>labels[c.checkId]);
  if (failures.length) messages.push(`${failures.join('、')}检查失败。`);
  if (coverage.expired) messages.push(`${coverage.expired} 项证据已过期。`);
  if (checks.some(c=>c.reason==='clock_skew')) messages.push('采集与接收时间不一致，请核对两端时钟。');
  if (checks.some(c=>c.sourceReason==='permission')) messages.push('采集权限不足，请核对采集账号的读取权限。');
  const [firstHost,service,live,ready,task] = ['cpu','service','live','ready','task-heartbeat'].map(id=>checks.find(c=>c.checkId===id));
  if (firstHost.receivedAt === null) messages.push('尚未收到主机样本。');
  if (view.baseProfile==='host')return messages.join('')||(coverage.fresh<coverage.applicable?
    '部分主机证据缺失或无效，请查看明细。':'主机检查均通过，业务健康仍需单独验证。');
  if (source.applicationState === 'not_adapted') messages.push('尚未配置应用采集计划。');
  else if (service.receivedAt === null) messages.push('尚未收到应用样本。');
  else {
    if ([live,ready].every(c=>c.sourceReason==='not_configured')) messages.push('最近一次应用上报未启用 live 和 ready。');
    else if (ready.sourceReason==='not_configured') messages.push('未启用 ready。');
    else if (live.sourceReason==='not_configured') messages.push('未启用 live，存活探测结果未知。');
    if (task.sourceReason==='not_configured') messages.push('关键任务尚未接入摘要，4 项结果未知。');
  }
  if (coverage.fresh < coverage.applicable && !messages.length) messages.push('部分证据缺失或无效，请查看分组明细。');
  return messages.join('') || '当前 '+checks.length+' 项检查均通过。网站入口和最终业务结果仍需单独验证。';
}

function link(label,id){
  const button=element('button','link',label);
  button.type='button';
  button.append(icon('arrow'));
  button.dataset.view=id;
  if(id==='trends')button.dataset.target='service';
  return button;
}
const categories={pass:'通过',fail:'失败',expired:'过期',unknown:'未知'};
export const category=c=>c.reason==='expired'?'expired':c.status;
function summary(view,business){
  const panel=element('section','summary card');
  const {fresh,applicable}=view.coverage;
  const score=element('div','score');
  const total=element('strong','',fresh);
  total.append(element('small','', ' / '+applicable));
  score.append(total,element('span','caption','有效检查'));
  const ring=document.createElementNS('http://www.w3.org/2000/svg','svg');
  ring.setAttribute('viewBox','0 0 80 80');ring.setAttribute('aria-hidden','true');
  const step=120/applicable;
  view.checks.forEach((c,i)=>{
    const arc=document.createElementNS(ring.namespaceURI,'circle');
    for(const [key,value] of Object.entries({cx:40,cy:40,r:36,pathLength:120,'stroke-dasharray':(step-1.5)+' '+(121.5-step),
      'stroke-dashoffset':-i*step,class:category(c)}))arc.setAttribute(key,value);
    ring.append(arc);
  });
  score.append(ring);
  const context=element('div','context');
  const connection=view.baseProfile==='host'?'主机'+state[view.source.state]+
    (business.resourceMetrics?' · 业务指标独立统计':' · 暂无可见业务指标'):'采集端'+state[view.source.state];
  context.append(element('h2',view.health,health[view.health]),
    element('span','caption',connection+' · 维护未知'));
  const counters=element('div','counters');
  const explanation=element('div','explanation');
  explanation.hidden=true;
  explanation.id='status-list';
  const group=element('div','status-group');
  const tip=element('p','caption',explain(view));
  explanation.append(group,tip);
  for(const [id,title] of Object.entries(categories)){
    const checks=view.checks.filter(c=>category(c)===id);
    const button=element('button','counter '+id);
    button.type='button';button.dataset.category=id;button.title='查看'+title+'项';
    button.setAttribute('aria-expanded','false');
    button.setAttribute('aria-controls',explanation.id);
    button.append(icon(id),element('span','',title),element('strong','',checks.length));
    button.onclick=()=>{
      const open=button.getAttribute('aria-expanded')==='false';
      for(const b of counters.children)b.setAttribute('aria-expanded',String(open&&button===b));
      explanation.hidden=!open;
      if(!open)return;
      group.replaceChildren();
      if(!checks.length)group.append(element('span','caption','没有“'+title+'”项'));
      for(const c of checks){
        const item=element('button','status-item '+id,labels[c.checkId]+' · '+reading(c));
        item.type='button';
        item.onclick=()=>{
          const key=Object.keys(groups).find(name=>groups[name].includes(c.checkId));
          const details=document.getElementById('evidence-'+key);
          details.open=true;
          details.querySelector('summary').focus();
          details.scrollIntoView({block:'nearest'});
        };
        group.append(item);
      }
    };
    counters.append(button);
  }
  panel.append(score,context,counters,link('接入诊断','diagnostics'),explanation);
  return panel;
}

function section(view,key){
  const rows=groups[key].map(id=>view.checks.find(c=>c.checkId===id));
  const part=element('section','card group '+key);
  const header=element('div','line');
  const {fresh,applicable,failed}=view.byGroup[key];
  header.append(element('h2','',titles[key]),element('span','count '+(failed?'fail':fresh===applicable?'pass':'unknown'),fresh+'/'+applicable+' 有效'));
  if(key==='service')header.append(link('历史趋势','trends'));
  if(key==='host')header.append(link('主机明细','host'));
  if(key==='task')header.append(link('任务明细','application'));
  const unit=key==='service'?view.source.serviceUnit:view.source.taskKey;
  part.append(header);
  if(key==='service'){
    const legend=element('div','legend');
    legend.append(element('span','beat-range','近 1 小时'),element('span','up','通过'),
      element('span','down','含失败'),element('span','gap','无观测'));
    part.append(legend);
  }
  if(key==='task'&&unit)part.append(element('p','unit',unit));
  const missingTask=key==='task'&&rows.every(c=>c.sourceReason==='not_configured'&&
    c.reason!=='expired'&&c.reason!=='clock_skew'&&c.status==='unknown');
  if(missingTask){
    const notice=element('div','missing-task');
    notice.append(icon('application'),element('strong','','任务摘要未接入'),link('查看接入诊断','diagnostics'));
    part.append(notice);
  }
  const list=element('dl',missingTask?'readings inactive':'readings');
  const details=element('details','evidence');
  details.id='evidence-'+key;
  details.append(element('summary','','检查证据'));
  if(key==='service'&&unit)details.append(element('p','unit',unit));
  for(const c of rows){
    const item=element('div','metric');
    const id=c.checkId;
    const value=element('dd',c.status);
    item.append(element('dt','',labels[id]),value);
    if(key==='service'||key==='host'&&id!=='uptime'){
      const chart=element('div',key==='service'?'beats':'spark');
      chart.dataset.history=id;
      chart.dataset.title=labels[id];
      value.append(chart,element('span','measured',reading(c)));
    }else value.textContent=missingTask?'—':reading(c);
    list.append(item);
    const detail=element('div','evidence-row');
    const verdict={pass:'通过',fail:'失败',unknown:'未知'}[c.status];
    detail.append(element('b',c.status,labels[id]+' · '+verdict),
      element('span','','观测 '+when(c.observedAt)+' · 有效 '+c.ttlMs/1000+' 秒'),
      element('span','','接收 '+when(c.receivedAt)+' · 到期 '+when(c.expiresAt)),
      element('code','',c.evidenceId??'暂无证据编号'));
    details.append(detail);
  }
  part.append(list);
  const foot=element('div','foot');
  if(!missingTask)foot.append(element('span','received','接收 '+when(rows[0].receivedAt)));
  if(key==='host')foot.prepend(element('span','caption','近 1 小时 · 0–100%'));
  part.append(foot,details);
  return part;
}

function paint(root,view,business){
  if(view.baseProfile==='none'){
    const panel=element('section','summary card'),context=element('div','context');
    context.append(element('h2','unknown','业务健康未知'),
      element('p','caption',business.resourceMetrics?'主机未接入 · 业务指标独立统计 · 维护未知':
        '暂无已授权的采集计划。请联系维护人登记主机或业务指标。'));
    panel.append(context,link('接入诊断','diagnostics'));
    root.replaceChildren(panel);
    return;
  }
  const opened=new Set([...root.querySelectorAll('details[open]')].map(d=>d.id));
  const active=root.querySelector('.counter[aria-expanded=true]')?.dataset.category;
  const focused=root.contains(document.activeElement)?document.activeElement:null;
  const old=focused?.closest('details')?.id;
  root.replaceChildren(summary(view,business),...Object.keys(view.byGroup).map(key=>section(view,key)));
  if(active)root.querySelector('[data-category="'+active+'"]').click();
  for(const detail of root.querySelectorAll('details')){
    detail.open=opened.has(detail.id);
    if(old===detail.id)detail.querySelector('summary').focus({preventScroll:true});
  }
  if(focused?.dataset.category)root.querySelector('[data-category="'+focused.dataset.category+'"]').focus({preventScroll:true});
}

// Poll one selected scope at a time. Expiry runs independently while the next request is in flight.
export function watchProduct(root, business, request, denied, trend, updated) {
  let poll, expiry, historyExpiry, history, historyMessage, stopped = false;
  async function loadHistory(){
    const start=performance.now(),wall=Date.now();
    try{
      const data=await trend(controller.signal);
      if(stopped)return;
      history=minuteHistory(data,business,Math.ceil(Math.max(Date.now()-wall,performance.now()-start)));
      showHistory(root,history);
      historyExpiry=setTimeout(()=>{history=null;historyMessage='等待更新';showHistory(root,null,historyMessage);},history.left);
    }catch(error){
      if(stopped)return;
      if([401,403,409].includes(error.status))return denied();
      history=null;
      historyMessage='历史暂不可用';
      showHistory(root,null,historyMessage);
    }
  }
  const controller = new AbortController();
  root.textContent = '正在读取监控证据…';
  async function update() {
    const start = performance.now(), wall = Date.now();
    try {
      const result = await request(controller.signal);
      if (stopped) return;
      if (result.scope?.businessId !== business.id || result.scope.environment !== business.environment ||
          result.business?.id !== business.id || result.business.environment !== business.environment ||
          result.dataMode !== 'installed_product' || result.baseProfile!==business.baseProfile) throw Error('invalid_overview');
      clearTimeout(expiry);
      clearTimeout(historyExpiry);
      history=null;
      const enabled=result.source?.state==='enabled';
      historyMessage=enabled?'读取中…':'未接入';
      function repaint() {
        if (stopped) return;
        const elapsed = Math.ceil(Math.max(performance.now()-start, Date.now()-wall));
        const now = result.evaluatedAt + elapsed;
        const view = evaluateProduct(result,now);
        paint(root,view,business);
        showHistory(root,history,historyMessage);
        if (view.nextExpiry !== null) expiry = setTimeout(repaint,view.nextExpiry-now);
      }
      repaint();
      updated(result.evaluatedAt);
      if(enabled)void loadHistory();
    } catch (error) {
      if (stopped) return;
      clearTimeout(expiry);
      if ([401,403,404,409].includes(error.status)) { denied(); return; }
      updated(null);
      root.textContent = '读取失败，当前状态未知。请刷新或等待下一次自动读取。';
    }
    if (!stopped) poll = setTimeout(update,60000);
  }
  void update();
  return () => {
    stopped = true;
    controller.abort();
    clearTimeout(poll);
    clearTimeout(historyExpiry);
    clearTimeout(expiry);
    root.replaceChildren();
  };
}
