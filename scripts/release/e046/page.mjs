// Offline snapshot only. No remote assets or runtime scripting.
const escape=value=>String(value??'未知').replace(/[&<>"']/g,c=>({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
})[c]);
const time=ms=>ms?new Date(ms+28800000).toISOString().slice(0,19).replace('T',' '):'暂无回执';
const names={
  source_missing:'等待 A 的 v1.1 回执',source_refresh:'重新核对 A 的近期证据',pressure:'资源保护已触发，暂停复查',
  product_window:'复核进程稳定性和采样范围',worker:'核对 worker 开关和心跳',schema:'核对两表八列、主键和索引',
  account_absent:'专用只读账号未配置',permissions:'核对列权限与单连接上限',writers:'排查并行发送任务',
  v1_receipts:'核对三轮 v1 双路回执和 live',traffic_missing:'自然请求窗口未知',traffic_review:'复核访问日志统计',
  traffic_insufficient:'九分钟自然请求样本不足',http_5xx:'复核业务请求 5xx',pool_incomplete:'补核连接池记录',pool_signals:'复核连接池异常',
  missing_receiver_observation:'缺少匹配版本的 B 回执',refresh_observation:'重新核对 B 的近期证据',
  host_stale:'主机入库需刷新',application_stale:'应用入库需刷新',cold_recheck:'待核对隔离恢复与费用账本',
  test_readback:'本轮缺少测试计划读回',joint_incomplete:'核对 B 同轮记录、定时器和备份候选',
  receiver_review:'复核接收进程与资源压力',pair_refresh:'两台主机的证据尚未在同一有效期内',
  'test_1.2.0':'核对测试清单、路由和到期时间',not_first_enrollment:'核对已有生产授权，勿重复登记',
  archive_pair:'核对同轮归档',host_rotation:'核对主机自然轮换',application_rotation:'核对应用自然轮换',
  day_or_resources:'核对同一进程 24 小时与资源趋势',review_platform_gaps:'复核平台观测缺口',
  P0:'P0 尚未验收',P1:'P1 尚未验收'
};
const causes={space_low:'空间不足',inode_low:'inode 余量低',io_full_high:'I/O 压力高',cpu:'CPU 压力高',memory:'内存压力高',unknown:'压力不可判定'};
const line=(name,value,ok=false)=>`<div class="line"><span>${escape(name)}</span><b class="${ok?'yes':''}">${escape(value)}</b></div>`;
const list=items=>items.length?`<ul>${items.map(k=>`<li>${escape(names[k]??k)}</li>`).join('')}</ul>`:'<p>已收集本轮所需记录，仍须人工复核。</p>';

export function page(r){
  const {source:a,receiver:b}=r;
  const extra=r.steadyGaps.filter(k=>!r.trialGaps.includes(k));
  const d=a.disk;
  const heart={recent:'近期有心跳',stale:'心跳已过期',missing:'缺少心跳',future:'时钟待核对'}[a.heartbeat]??'未知';
  const account={present:'已配置',absent:'未配置',locked_or_expired:'已锁定或过期',host_conflict:'主机冲突'}[a.account]??'未知';
  const test={verified:'生成时已读回',historical:'曾读回 · 待刷新',unpaired:'记录未配对',clock_error:'时钟异常'}[b.test]??'待核对';
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>米立 AI · Alpha 发布核对</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f3f7f7;color:#172f39;font:15px/1.6 system-ui,sans-serif}
main,header{width:min(1100px,92vw);margin:auto}header,.line,.top{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
header{padding:20px 0;border-bottom:1px solid #cedddd}strong{font-size:20px}small,span,p,footer{color:#506b75}small,footer{font-size:13px}
i{font-style:normal;background:#def3eb;color:#066e61;border-radius:6px;padding:4px 9px;font-weight:650;font-size:13px}
.top{padding:27px 0 19px}h1,h2,p{margin:0}h1{font-size:28px}h2{font-size:18px;margin-bottom:8px}
label{background:#fff1d7;color:#894900;border-radius:8px;padding:6px 14px;font-weight:bold}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}article{background:white;border:1px solid #d7e3e5;border-radius:15px;padding:21px 24px;min-width:0}
article:first-child{border-top:4px solid #267a72}article:nth-child(2){border-top:4px solid #385c77}
.line{padding:8px 0;border-bottom:1px solid #edf1f2}.yes{color:#007369}p{margin-top:8px}ul{padding-left:18px;margin:12px 0}
li::marker{color:#b67216}code{font-size:13px;overflow-wrap:anywhere}footer{padding:20px 0 28px}b{font-weight:600}
@media(max-width:760px){.grid{grid-template-columns:1fr}h1{font-size:23px}article{padding:17px}.line{font-size:14px}}
</style></head><body><header><strong>米立 AI　<i>ALPHA　/　E046</i></strong><small>离线快照　${time(r.asOf)} UTC+8</small></header>
<main><div class="top"><div><h1>公众号执行队列 · 发布核对</h1><p>vite-ai / production　·　清单 1.0.0　·　每 5 分钟 1 点，预计每日 288 / 320 点</p></div><label>HOLD　未放行</label></div>
<div class="grid"><article><h2>A　微搭 AI 采集端</h2><small>只读工具 v1.1　·　${time(a.at)}</small>
${line('文件校验','签名及 12 个文件一致',true)}
${line('资源保护',d?(d.reasons.map(k=>causes[k]).join('、')||'本轮未触发'):'待现场核对')}
${d?line('空间 / inode 余量',(d.space??'未知')+' MiB / '+(d.inode??'未知')+'%')+line('I/O 当前 / 峰值 / 复读',(d.io??'未知')+'% / '+(d.peak??'未知')+'% / '+d.waits+' 次')+(d.stop?line('停止位置',d.stop):''):''}
${line('worker 心跳 / 只读账号',a.at?heart+' / '+account:'待核对')}
${a.at?line('表结构与索引 / 列权限', (a.issues.includes('schema')?'待核对':'已核对')+' / '+(a.issues.some(k=>['permissions','account_absent'].includes(k))?'待核对':'已核对')):''}
${line('已知写入者',a.writers==='none_seen'?'两次未见冲突':a.writers==='conflict'?'发现冲突':'待核对')}
${line('自然流量 · 样本充足分钟',a.sample?a.sample.complete+' / 9':'无新版统计')}
${a.connectionPool?line('连接池日志覆盖 / 异常信号',a.connectionPool.covered+' 分钟 / '+(a.connectionPool.signals??'未知')):''}
${a.sample?line('请求 / 5xx / P95',(a.sample.requests??'未知')+' / '+(a.sample.errors??'未知')+' / '+(a.sample.p95ms??'未知')+' ms'):''}
<p>每分钟至少 20 次自然请求。空窗口和未知等待时间均保留为未知。未验证采集对主服务的影响。</p></article>
<article><h2>B　米立 AI 接收端</h2><small>以下均为取证时记录　·　${time(b.at)}</small>
${line('生产 v2',b.plan==='absent'?'尚未登记':'需复核')}
${line('测试计划 1.2.0',test,b.test==='verified')}
${b.recent?line('近一小时采样 / 压力记录',b.recent.samples+' 次 / '+b.recent.pressure+' 次'):''}
${b.streams.length===2?line('v1 主机 / 应用保留记录',b.streams.map(s=>s.rows??'未知').join(' / ')):''}
${b.streams.map(s=>line((s.key==='host'?'主机':'应用')+' · 归档',s.rotation?s.files+' 份，核对 '+s.checkedRows+' 行':'待核对',s.rotation)).join('')}
${line('隔离恢复与费用核对',b.restored?'回执一致':'未确认',b.restored)}
${line('本次进程 / 全天记录',b.at?b.minutes+' 分钟 / '+(b.day?'已观测':'待核对'):'待核对')}
<p>${b.earliest&&!b.day?'同一进程最早于 '+time(b.earliest)+' 满 24 小时，届时仍需核对采样质量。':'归档文件只证明保留记录，异地恢复与接管需独立验证。'}</p></article>
<article><h2>30 分钟试运行 · 待双方评审</h2>${list(r.trialGaps)}
<p>须确认登录、负载余量、性能、值守与停用人，并取得双方专项批准。此页不能启用上报。</p></article>
<article><h2>常驻监控 · 另需核对</h2>${list(extra)}
${r.phases.map(g=>line(g.phase+' 阶段验收',g.passed+' / '+g.total)).join('')}
<p>试运行到期后停止。生产回执、停发和撤权仍须单独核对。基础检查与业务指标分别计数。</p></article></div>
<footer>B 端核对版本　<code>${escape(r.release)}</code>　·　仅反映生成时本机证据，打开页面不会刷新或连接主机。</footer></main></body></html>`;
}
