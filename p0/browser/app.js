const $ = id => document.getElementById(id);
const pendingKey = 'mily.monitorLogoutPending';
const allKey = 'mily.logoutAllPending';
let expiryTimer;
let busy = false, generation = 0, currentSubject, currentSessionRef, confirmedTarget;
const controls = ['refresh', 'login', 'logout', 'logout-all', 'retry-all', 'leave-all'];
async function request(path, method = 'GET', credential, logoutId, sessionRef) {
  const headers = { 'X-Mily-Request': 'monitor' };
  if (credential) headers.Authorization = `Bearer ${credential}`;
  if (logoutId) headers['X-Mily-Logout-ID'] = logoutId;
  if (sessionRef) headers['X-Mily-Session-Ref'] = sessionRef;
  const response = await fetch('/monitor/api/' + path, { method, headers, credentials: 'same-origin',
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(6000) });
  if (!response.ok) { const error = new Error('request_failed'); error.status = response.status; throw error; }
  return response.status === 204 ? null : response.json();
}
function clearMonitoring() { clearTimeout(expiryTimer); $('monitoring').hidden = true; $('monitoring-status').textContent = ''; $('monitoring-summary').textContent = ''; $('monitoring-checks').replaceChildren(); }
function hideData() { clearMonitoring(); $('workspaces').hidden = true; $('workspace-list').replaceChildren(); $('workspace-detail').hidden = true; $('workspace-detail').textContent = ''; $('workspace-status').textContent = ''; $('identity').textContent = ''; $('list').replaceChildren(); $('businesses').hidden = true; }
function retryState() {
  hideData(); $('login').hidden = true; $('logout').hidden = false;
  $('logout').textContent = '重试退出监控'; $('status').textContent = '监控退出尚未确认，请重试。';
}
async function load() {
  const current = ++generation;
  hideData(); currentSubject = undefined; currentSessionRef = undefined;
  for (const id of ['login', 'logout', 'logout-all', 'retry-all', 'leave-all']) $(id).hidden = true;
  if (sessionStorage.getItem(allKey)) { allPending(); return; }
  if (sessionStorage.getItem(pendingKey)) { retryState(); return; }
  $('status').textContent = '正在确认监控会话…';
  try {
    const session = await request('session');
    const { businesses } = await request('businesses');
    const { workspaces } = await request('workspaces');
    if (current !== generation) return;
    currentSubject = session.subject;
    currentSessionRef = session.sessionRef;
    $('identity').textContent = `监控身份：${session.subject}`;
    for (const business of businesses) {
      const item = document.createElement('li'), label = document.createElement('span'), button = document.createElement('button');
      label.textContent = `${business.name} · ${business.id} / ${business.environment}`;
      button.type = 'button'; button.textContent = '查看监控状态';
      button.onclick = () => action(() => showMonitoring(business));
      item.append(label, document.createTextNode(' '), button); $('list').append(item);
    }
    for (const binding of workspaces) {
      const item = document.createElement('li'), label = document.createElement('span'), button = document.createElement('button');
      label.textContent = `${binding.businessId} / ${binding.environment} · ${binding.workspaceId} `;
      button.type = 'button'; button.textContent = '查看绑定资料';
      button.onclick = () => action(() => showWorkspace(binding.workspaceId));
      item.append(label, button); $('workspace-list').append(item);
    }
    $('workspaces').hidden = false;
    $('workspace-status').textContent = workspaces.length ? '' : '当前身份没有可访问的 Workspace 绑定。';
    $('status').textContent = businesses.length ? '已连接监控会话' : '当前身份没有授权业务';
    $('businesses').hidden = false; $('logout').hidden = false; $('logout').textContent = '退出当前监控会话';
    $('logout-all').hidden = !session.capabilities?.logoutAll;
  } catch (error) {
    if (current !== generation) return;
    hideData();
    if (error.status === 401) { $('status').textContent = '监控尚未登录或会话已失效'; $('login').hidden = false; }
    else $('status').textContent = '监控服务暂不可用，请稍后刷新。';
  }
}
async function showWorkspace(id) {
  clearMonitoring();
  const current = ++generation, credential = localStorage.getItem('authToken');
  $('workspace-detail').hidden = true; $('workspace-detail').textContent = '';
  $('workspace-status').textContent = '正在核对 Workspace 与业务授权…';
  if (!credential) { $('workspace-status').textContent = '请先登录工作台，再重新登录监控。'; return; }
  try {
    const result = await request('workspaces/' + id,'GET',credential);
    if (current !== generation || localStorage.getItem('authToken') !== credential) return;
    $('workspace-detail').textContent = `${result.workspace.title} · ${result.business.name} · ${result.business.id} / ${result.business.environment}`;
    $('workspace-detail').hidden = false; $('workspace-status').textContent = '已验证 Workspace 业务范围';
  } catch (error) {
    if (current !== generation) return;
    $('workspace-status').textContent = error.status === 401 ? '工作台与监控会话不一致或已失效，请重新登录监控。' :
      error.status === 404 || error.status === 403 ? 'Workspace 绑定或业务授权不可用，请刷新。' : '工作台验证暂不可用，尚未取得资料。';
  }
}
async function showMonitoring(business) {
  const current = ++generation, started = performance.now();
  clearMonitoring(); $('workspace-detail').hidden = true; $('workspace-detail').textContent = '';
  $('monitoring').hidden = false; $('monitoring-status').textContent = '正在核对业务授权并读取监控…';
  const expired = () => {
    if (current !== generation) return;
    clearMonitoring(); $('monitoring').hidden = false;
    $('monitoring-status').textContent = '快照已过期，当前状态未知。请重新查看监控状态。';
  };
  try {
    const result = await request(`businesses/${encodeURIComponent(business.id)}/${encodeURIComponent(business.environment)}/monitoring`);
    if (current !== generation) return;
    if (result.scope?.businessId !== business.id || result.scope?.environment !== business.environment || result.dataMode !== 'synthetic') throw new Error('unexpected_snapshot');
    // Bound display freshness using server evaluation time and monotonic request elapsed time.
    const fresh = result.checks.filter(c => c.reason === 'fresh');
    const remaining = fresh.length ? Math.min(...fresh.map(c => Math.min(c.observedAt,c.receivedAt) + c.ttlMs - result.evaluatedAt)) - (performance.now() - started) : null;
    if (remaining !== null && (!Number.isFinite(remaining) || remaining <= 0)) { expired(); return; }
    const health = {healthy:'正常',degraded:'降级',unavailable:'不可用',unknown:'未知'};
    const status = {pass:'通过',fail:'失败',unknown:'未知',not_applicable:'不适用'};
    const reasons = {fresh:'证据有效',missing:'缺少样本',expired:'数据过期',invalid:'数据无效',clock_skew:'时钟偏差',not_applicable:'不适用'};
    $('monitoring-status').textContent = '合成验证数据，不代表线上业务状态。';
    $('monitoring-summary').textContent = `${business.name} · ${business.id} / ${business.environment} · ${health[result.health] ?? '未知'} · 有效检查 ${result.coverage.fresh}/${result.coverage.applicable} · 求值时间 ${new Date(result.evaluatedAt).toLocaleString('zh-CN')}`;
    for (const check of result.checks) {
      const item = document.createElement('li');
      item.textContent = `${check.checkId}：${status[check.status] ?? '未知'}（${reasons[check.reason] ?? '数据无效'}） · ${check.critical ? '关键检查' : '普通检查'} · 有效期 ${check.ttlMs/1000} 秒 · 采集 ${check.observedAt === null ? '暂无' : new Date(check.observedAt).toLocaleString('zh-CN')} · 证据 ${check.evidenceId ?? '暂无'}`;
      $('monitoring-checks').append(item);
    }
    if (!result.checks.length) $('monitoring-checks').textContent = '尚未配置检查，当前状态未知。';
    if (remaining !== null) expiryTimer = setTimeout(expired, Math.min(remaining,2147483647));
  } catch (error) {
    if (current !== generation) return;
    clearMonitoring(); $('monitoring').hidden = false;
    $('monitoring-status').textContent = error.status === 401 ? '监控会话已失效，请刷新并重新登录。' :
      error.status === 403 || error.status === 404 ? '业务授权不可用，请刷新。' : '监控读取失败，当前状态未知。请重试。';
  }
}
async function action(fn) {
  if (busy) return; busy = true;
  for (const id of controls) $(id).disabled = true;
  try { await fn(); } finally { busy = false; for (const id of controls) $(id).disabled = false; }
}
$('refresh').onclick = () => action(load);
$('login').onclick = () => action(async () => {
  const credential = localStorage.getItem('authToken');
  if (!credential) { $('status').textContent = '请先打开工作台并完成登录，然后返回此页。'; return; }
  $('status').textContent = '正在验证工作台身份…';
  try { await request('login', 'POST', credential); await load(); }
  catch (error) {
    if (error.status === 409) await load();
    else $('status').textContent = error.status === 401 ? '工作台身份无效，请重新登录工作台。' : '监控登录未完成，请稍后重试。';
  }
});
$('logout').onclick = () => action(async () => {
  ++generation; sessionStorage.setItem(pendingKey, '1'); hideData(); $('status').textContent = '正在退出监控…';
  try { await request('logout', 'POST'); sessionStorage.removeItem(pendingKey); await load(); }
  catch { retryState(); }
});
function allPending(changed = false) {
  ++generation; hideData();
  for (const id of ['login', 'logout', 'logout-all']) $(id).hidden = true;
  $('retry-all').hidden = changed; $('leave-all').hidden = !changed;
  $('status').textContent = changed ? '浏览器会话已变更，无法用当前会话查询原退出请求。' : '全部设备退出尚未确认；已提交的请求会在后台继续重试。';
}
const fingerprint = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))))
  .map(byte => byte.toString(16).padStart(2, '0')).join('');
async function endAll() {
  const pending = JSON.parse(sessionStorage.getItem(allKey));
  if (!pending) return;
  allPending(); $('status').textContent = '正在确认全部设备退出…';
  try {
    let result = await request('logout-all', 'POST', undefined, pending.id, pending.sessionRef);
    for (let n = 0; result.status === 'pending' && n < 8; n++) {
      await new Promise(resolve => setTimeout(resolve, 500));
      result = await request('logout-all', 'GET', undefined, pending.id);
    }
    if (result.status !== 'complete') { allPending(); return; }
    // A delayed acknowledgement cannot remove a newer workbench login or replace its HttpOnly cookie.
    const candidate = localStorage.getItem('authToken');
    if (candidate && pending.workshopHash && await fingerprint(candidate) === pending.workshopHash &&
        localStorage.getItem('authToken') === candidate) localStorage.removeItem('authToken');
    sessionStorage.removeItem(allKey); await load();
    if ($('login').hidden === false) $('status').textContent = '全部设备已退出，请重新登录。';
  } catch (error) { allPending(error.status === 401); }
}
$('logout-all').onclick = () => {
  confirmedTarget = { subject: currentSubject, sessionRef: currentSessionRef };
  $('confirm-all').showModal();
};
$('confirm-cancel').onclick = () => $('confirm-all').close();
$('confirm-submit').onclick = () => {
  $('confirm-all').close();
  void action(async () => {
    const candidate = localStorage.getItem('authToken');
    const workshopHash = candidate?.startsWith(confirmedTarget.subject + ':') ? await fingerprint(candidate) : null;
    sessionStorage.setItem(allKey, JSON.stringify({ id: crypto.randomUUID(), sessionRef: confirmedTarget.sessionRef, workshopHash }));
    await endAll();
  });
};
$('retry-all').onclick = () => action(endAll);
$('leave-all').onclick = () => action(async () => { sessionStorage.removeItem(allKey); await load(); });
// Workbench logout in another tab removes authToken only after server confirmation.
// Recheck the cookie's identity; an older read may not repaint data after this invalidation.
window.addEventListener('storage', event => { if (event.key === 'authToken') void load(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !busy) void load(); });
await action(load);
