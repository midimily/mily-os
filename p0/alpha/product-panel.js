import {evaluateProduct,groups} from './product.mjs';

const titles = {host:'主机资源',service:'主服务',task:'关键任务'};
const labels = {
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

function reading(c) {
  if (c.reason === 'expired') return '已过期';
  if (c.reason === 'clock_skew') return '时钟偏差';
  if (c.checkId.startsWith('task-') && c.sourceReason==='not_configured') return '摘要未接入';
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
  if (source.state === 'not_connected') return '当前环境尚未登记基础采集端。单独授权的业务指标按各自证据展示。';
  if (source.state === 'revoked') return '采集授权已撤销，旧样本已隐藏。';
  const messages = [];
  const failures = checks.filter(c=>c.status === 'fail').map(c=>labels[c.checkId]);
  if (failures.length) messages.push(`${failures.join('、')}检查失败。`);
  if (coverage.expired) messages.push(`${coverage.expired} 项证据已过期。请核对采集端是否暂停、试运行是否结束，以及队列是否积压。`);
  if (checks.some(c=>c.reason==='clock_skew')) messages.push('采集与接收时间不一致，请核对两端时钟。');
  if (checks.some(c=>c.sourceReason==='permission')) messages.push('采集权限不足，请核对采集账号的读取权限。');
  const [firstHost,service,live,ready,task] = ['cpu','service','live','ready','task-heartbeat'].map(id=>checks.find(c=>c.checkId===id));
  if (firstHost.receivedAt === null) messages.push('尚未收到主机样本。');
  if (source.applicationState === 'not_adapted') messages.push('尚未配置应用采集计划。');
  else if (service.receivedAt === null) messages.push('尚未收到应用样本。');
  else {
    if ([live,ready].every(c=>c.sourceReason==='not_configured')) messages.push('最近一次应用上报未启用 live 和 ready，进程状态无法证明接口可用。');
    else if (ready.sourceReason==='not_configured') messages.push('未启用 ready，业务依赖的就绪状态未知。');
    else if (live.sourceReason==='not_configured') messages.push('未启用 live，存活探测结果未知。');
    if (task.sourceReason==='not_configured') messages.push('关键任务尚未接入摘要，4 项结果未知。');
  }
  if (coverage.fresh < coverage.applicable && !messages.length) messages.push('部分证据缺失或无效，请查看分组明细。');
  return messages.join('') || '当前 12 项检查均通过。网站入口和最终业务结果仍需单独验证。';
}

function summary(view) {
  const panel = element('section','summary card');
  const score = element('div','score');
  const {fresh,applicable} = view.coverage;
  const total = element('strong','',fresh);
  total.append(element('small','',` / ${applicable}`));
  const strip = element('div','strip');
  strip.setAttribute('aria-hidden','true');
  for (const c of view.checks) strip.append(element('span',c.status));
  score.append(element('span','caption','基础检查 · 有效项'),total,strip);
  const content = element('div','context');
  const top = element('div','line');
  top.append(element('h2',view.health,health[view.health]),element('span','muted',`基础采集端${state[view.source.state]}  ·  维护状态未知`));
  content.append(top,element('p','explanation',explain(view)));
  panel.append(score,content);
  return panel;
}

function section(view, key) {
  const rows = groups[key].map(id=>view.checks.find(c=>c.checkId===id));
  const part = element('section',`card group ${key}`);
  const header = element('div','line');
  const {fresh,applicable,failed} = view.byGroup[key];
  header.append(element('h2','',titles[key]),element('span',`count ${failed?'fail':fresh===applicable?'pass':'unknown'}`,`${fresh}/${applicable} 有效`));
  const unit = key==='service' ? view.source.serviceUnit : view.source.taskKey;
  part.append(header);
  if (key !== 'host') part.append(element('p','unit',unit || '暂未配置'));
  const list = element('dl','readings');
  const details = element('details','evidence');
  details.id = 'evidence-'+key;
  details.append(element('summary','','查看证据与有效期'));
  for (const c of rows) {
    const item = element('div','metric');
    item.append(element('dt','',labels[c.checkId]),element('dd',c.status,reading(c)));
    if (key==='host' && c.checkId!=='uptime') {
      const bar = element('progress',c.status);
      bar.setAttribute('aria-label',labels[c.checkId]);
      bar.value = c.reason==='fresh' ? c.value : 0;
      if (c.reason!=='fresh') bar.hidden = true;
      item.append(bar);
    }
    list.append(item);
    const detail = element('div','evidence-row');
    const ttl = `有效期 ${c.ttlMs/1000} 秒` + (['fresh','expired'].includes(c.reason) ? ` · 到期 ${when(c.expiresAt)}` : '');
    const verdict = {pass:'通过',fail:'失败',unknown:'未知'}[c.status];
    detail.append(element('b',c.status,`${labels[c.checkId]} · ${verdict}`),
      element('span','',`观测 ${when(c.observedAt)} · ${ttl}`),
      element('span','',`接收 ${when(c.receivedAt)} · ${c.reason}`),
      element('code','',c.evidenceId ?? '暂无证据编号'));
    details.append(detail);
  }
  part.append(list);
  if (key!=='task' || rows.some(c=>c.observedAt!=null)) {
    part.append(element('p','received',`最近接收  ${when(rows[0].receivedAt)}`));
  }
  if (key==='task' && rows.some(c=>c.reason==='fresh') && rows.find(c=>c.checkId==='task-success')?.reason==='missing') {
    part.append(element('p','caption','缺少成功记录。心跳和积压只能说明任务运行情况。'));
  }
  part.append(details);
  return part;
}

function paint(root,view) {
  const opened = new Set([...root.querySelectorAll('details[open]')].map(d=>d.id));
  const focus = root.contains(document.activeElement) ? document.activeElement.closest('details')?.id : null;
  const footer = element('p','fineprint',`评估于 ${when(view.evaluatedAt)} · 浏览器本地时间 · 每 60 秒读取平台记录。采集调度状态请在采集端核对。`);
  root.replaceChildren(summary(view),...Object.keys(groups).map(key=>section(view,key)),footer);
  for (const detail of root.querySelectorAll('details')) {
    detail.open = opened.has(detail.id);
    if (focus === detail.id) detail.querySelector('summary').focus({preventScroll:true});
  }
}

// Poll one selected scope at a time. Expiry runs independently while the next request is in flight.
export function watchProduct(root, business, request, denied) {
  let poll, expiry, stopped = false;
  const controller = new AbortController();
  root.textContent = '正在读取监控证据…';
  async function update() {
    const start = performance.now(), wall = Date.now();
    try {
      const result = await request(controller.signal);
      if (stopped) return;
      if (result.scope?.businessId !== business.id || result.scope.environment !== business.environment ||
          result.business?.id !== business.id || result.business.environment !== business.environment ||
          result.dataMode !== 'installed_product' || result.checks?.length !== 12) throw Error('invalid_overview');
      clearTimeout(expiry);
      function repaint() {
        if (stopped) return;
        const elapsed = Math.ceil(Math.max(performance.now()-start, Date.now()-wall));
        const now = result.evaluatedAt + elapsed;
        const view = evaluateProduct(result,now);
        paint(root,view);
        if (view.nextExpiry !== null) expiry = setTimeout(repaint,view.nextExpiry-now);
      }
      repaint();
    } catch (error) {
      if (stopped) return;
      clearTimeout(expiry);
      if ([401,403,404,409].includes(error.status)) { denied(); return; }
      root.textContent = '读取失败，当前状态未知。请刷新或等待下一次自动读取。';
    }
    if (!stopped) poll = setTimeout(update,60000);
  }
  void update();
  return () => {
    stopped = true;
    controller.abort();
    clearTimeout(poll);
    clearTimeout(expiry);
    root.replaceChildren();
  };
}
