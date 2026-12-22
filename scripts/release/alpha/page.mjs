import {localTime} from './round.mjs';
import {route} from './wechat-flow.mjs';

const esc=x=>String(x??'未知').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const short=t=>t?localTime(t).slice(5):'暂无';
const chip=(value,ok=false)=>`<span class="chip ${ok?'good':''}">${esc(value)}</span>`;
const line=(name,value)=>`<div class="fact"><span>${esc(name)}</span><strong>${esc(value)}</strong></div>`;
const reasons={space_low:'空间不足',inode_low:'inode 余量不足',io_full_high:'I/O 等待偏高',memory:'内存压力',cpu:'CPU 压力',unknown:'压力未知'};
const labels={
  followup:'按当前生产登记核对回执和停发状态',
  pressure:'vite-ai 已按保护策略暂停',source:'vite-ai 等待初次复查',source_review:'vite-ai 仍有现场证据待核',
  platform:'mily-os 记录需复核',cold:'mily-os 待验证升级副本',refresh:'发布前刷新双机状态',review:'双方确认窗口和风险'
};
export function dayLabel(day){
  if(day.state==='unknown')return '缺少有效记录';
  if(day.state==='observed')return '取证时已满足全天运行条件';
  if(day.state==='historical')return '曾满足全天运行条件，当前状态待刷新';
  if(day.state==='collecting')return '已记录 '+day.minutes+' / 1440 分钟 · 持续观察中';
  return '已满一天，采样或入库质量待核对';
}
export function planLabel(r){
  const x=r.receipt;
  if(r.shown)return '三轮已展示 · 已核对停发';
  if(r.manual)return '发送端确认入库 '+r.manual.count+' 次 · 已人工停发';
  if(r.display)return '限时试运行 · 产品总览已展示 '+r.display.count+'/3';
  if(x.state==='absent')return '生产未登记';
  if(x.state==='revoked')return '已撤权，待验证旧身份';
  if(x.state==='expired')return '授权已到期';
  if(x.state!=='configured')return '登记待核对';
  if(r.at<x.expires&&r.steady)return '常驻授权 · '+(r.steady.recent?'已核对入库':'历史入库记录');
  return r.at>=x.expires?'已过原有效期，待刷新':(x.trial?'限时试运行':'常驻授权')+' · '+(x.received?'本轮已入库':'等待本轮首报');
}
export function next(r){
  const x=r.receipt;
  if(r.shown)return ['复核限时试运行','三轮已展示并停发。到期后核实旧身份拒绝和含业务库的备份，常驻需双方另行批准。',''];
  if(r.manual)return ['保留人工停发记录','维护人提供的状态确认定时器已停用。没有完整的三轮网页对照记录。常驻需另行批准，请勿重复首签。',''];
  if(r.display)return ['保持产品总览和向导打开','本机向导记录于 '+short(r.display.at)+'，三轮完成后还需核对停发。请留意终端登录提示，无需重复启用。',''];
  if(x?.state==='revoked')return ['验证旧身份已失效','确认 vite-ai 已停止发送，旧身份读取和写入均被拒，测试计划及基础采集仍正常。',''];
  if(x?.state==='expired'||x?.expires<=r.at)return ['核对到期停发','先确认 vite-ai 已停发。保留窗口内回执，核实独立副本和现场性能。'+(x.trial?'常驻需双方另行批准。':'核对续期安排，请勿重复首签。'),''];
  if(r.steady)return [r.steady.recent?'已入库，继续定时采集':'查看产品总览的最新接收时间',
    '第 '+x.generation+' 代授权，已核对序号 '+r.steady.sequence+'。计划每 5 分钟采集，遇到压力会跳过。'+
    '本页是离线记录，日常查看 mily-os 即可。请在 '+localTime(x.expires)+' UTC+8 前轮换。',''];
  if(x?.state==='configured'&&!x.trial)return [x.received?'核对常驻新鲜度':'等待本代首报',
    'mily-os 已登记 30 天授权。按 5 分钟周期核对 vite-ai 的发送回执与平台最近入库。授权到期前须轮换。','pnpm --silent platform:steady verify'];
  if(x?.state==='configured')return [x.received?'核对后续周期':'核对首报','仅按批准的窗口观察。核对计划、实际回执、压力和错误，禁止自动续期。',''];
  if(x?.state==='absent'&&r.receiver?.restored&&r.launchIssues){
    const prior=r.release.startsWith('e045-');
    const a=r.source;
    if(!prior&&a?.at>=r.since){
      const blocked=[];
      if(a.issues.includes('pressure'))blocked.push('上次触发资源保护，等待自然恢复');
      else{
        if(a.issues.includes('permissions'))blocked.push('核实专用账号原有授权，勿重建');
        if(a.recentV1?.live==='fail')blocked.push('最近一次 live 失败');
      }
      if(blocked.length)return ['平台已升级 · 公众号队列待首报',
        blocked.join('。')+'。条件恢复后从原入口继续，不用重发版本或等满一天。','pnpm --silent platform:wechat run'];
      if(a.recentV1?.lastThree===false||a.sample?.requests===0){
        const ready=route(r,r.at)==='window';
        return [ready?'可确认 30 分钟限时首报':'刷新现场后继续首报',
          (a.recentV1?.lastThree===false?'最近三轮基础采集未全部确认。':'')+
          (a.sample?.requests===0?'近九分钟没有自然业务请求，延时未知。':'')+
          '向导核对最新双路入库、只读权限和压力。历史缺口留待常驻验收。','pnpm --silent platform:wechat run'];
      }
    }
    return [prior?'合并发布 mily-os E047':'准备公众号队列首报',
      '入口会先读取现场，跳过已完成的操作。全天观察与自然轮换独立验收。'+
      (r.tasks.includes('pressure')?'vite-ai 上次触发压力保护，请在自然低负载下继续。':
        '通过现场检查后由双方确认 30 分钟试运行。'),'pnpm --silent platform:wechat run'];
  }
  if(r.tasks.includes('platform'))return ['先核对 mily-os 的最新记录','版本、身份、授权范围或近期观测仍有缺口。先确认原因，保持关闭。','pnpm --silent platform:alpha refresh'];
  if(r.tasks.includes('cold'))return ['核对 mily-os 的升级副本','已核对过的归档与测试计划无需单独重查。命令会定位本轮启动前的副本，确认后才封存和隔离复核。','pnpm --silent platform:alpha backup'];
  if(r.tasks.includes('pressure'))return ['等待 vite-ai 的自然低负载窗口','压力恢复后由维护人运行一次。按提示选择准备或发布，已完成的步骤自动跳过。','pnpm --silent platform:wechat run'];
  if(r.tasks.includes('source')||r.tasks.includes('source_review'))return ['核对 vite-ai 现场证据','沿用已有记录，只处理缺项。自然流量不足时保留未知。','pnpm --silent platform:wechat run'];
  if(r.tasks.includes('refresh'))return ['准备评审时再刷新','在 vite-ai 新回执生成后运行一次。mily-os 验证和本机更新由同一命令完成。','pnpm --silent platform:alpha refresh'];
  return ['请双方维护人评审','核实业务影响、容量、真实登录、值守人和停发安排。未获专项批准前保持关闭。',''];
}
export function render(r){
  const {source:a,receiver:b,proof,pairedAtRead}=r;
  const io=a?.disk,blocked=!!io?.reasons.length;
  const [action,description,command]=next(r);
  const checked=b?.test==='verified'||b?.test==='historical';
  const x=r.receipt,issued=['configured','expired'].includes(x.state),steady=issued&&!x.trial;
  const pair=r.steady;
  const summary=`vite-ai · 公众号执行队列 / 生产 · 1.0.0
mily-os 平台 ${r.release} · 本轮启动 ${localTime(r.since)} UTC+8
vite-ai 发送候选 v1.8.1 · ${a?short(a.at):'未取证'} · ${blocked?io.reasons.map(k=>reasons[k]).join('、'):'请查看本轮证据'}
mily-os ${short(b?.at)} · ${proof?'同进程双路已见轮换':'轮换待核'} · ${b?.restored?'隔离复核已记录':'隔离复核待确认'}
全天观察 · ${dayLabel(r.day)}
${planLabel(r)} · ${pair?'序号 '+pair.sequence+' · 入库 '+short(pair.receivedAt)+' · 当时待发 0':r.tasks.map(k=>labels[k]).join('，')}`;
  const archive=proof?'同一进程已核实':'待核对';
  const pairing=pairedAtRead?'性能复查相隔 '+r.difference+' 秒':'性能复查缺少同一时段的记录';
  const time=(t)=>`<time>${short(t)}</time>`;
  const state=r.manual?'已人工停发':r.shown?'已核对三轮并停发':blocked?'按策略暂停':!a?'缺少回执':r.tasks.includes('source_review')?'有待核项':'已取得回执';
  const phase=(idx,text,done,waiting)=>`<div class="step ${done?'done':waiting?'wait':''}"><i>${done?'✓':idx}</i>${text}</div>`;
  const item=(t,text)=>`<li>${time(t)}<span>${esc(text)}</span></li>`;
  const log=[{at:r.since,text:'mily-os 启动，开始本轮观察'},
    ...(r.restore?[{at:r.restore.at,text:'mily-os 隔离恢复核对完成，费用账本一致，未切换'}]:[]),...r.timeline.map(t=>({at:t.at,
    text:'mily-os 核对 · '+t.files+' 份归档'+(t.rotation?' · 双路轮换已确认':'')+(t.readback?' · 测试计划读回成功':'')})),
    ...(pair?[{at:pair.at,text:'公众号执行队列 · 已核对入库和发送回执 · 序号 '+pair.sequence}]:[]),
    ...(a?[{at:a.at,text:'vite-ai 现场复查 · '+(steady?'详见性能记录':state)}]:[])].filter(t=>t.at).sort((x,y)=>y.at-x.at);
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>vite-ai · 本轮发布进度</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#18323c;background:#f3f7f8;font:15px/1.6 -apple-system,system-ui,sans-serif;font-variant-numeric:tabular-nums}
header{background:white;border-bottom:1px solid #d6e2e4}.wrap,main{width:min(1090px,92%);margin:auto}
.wrap,h2,.row,.fact,.step{display:flex;align-items:center;gap:10px}.wrap,.row,.fact{justify-content:space-between;flex-wrap:wrap}
.wrap{padding:15px 0}.brand{font-size:20px;font-weight:700}.logo{background:#00796f;color:#fff;padding:3px 8px;border-radius:8px}
h1,h2,h3,p{margin:0}h1{font-size:26px;letter-spacing:.02em}h2{font-size:18px}h3{font-size:19px}p{margin-top:7px}
span,small,p,time,footer{color:#526b76}small,footer{font-size:13px}.intro{padding:27px 0 19px}
.chip{color:#91530a;background:#fff1d7;border-radius:7px;padding:4px 10px;font-size:14px;font-weight:650}
.good,.done i{background:#e0f4ee;color:#007364}section,article{background:white;border:1px solid #d9e4e7;border-radius:14px;padding:21px 24px;min-width:0}
.steps{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;padding-bottom:18px;border-bottom:1px solid #e1eaed;margin-bottom:19px}
.step{border-top:4px solid #dfe8ec;color:#627681;padding-top:11px;font-weight:600}
i{font-style:normal;background:#edf3f5;width:25px;height:25px;display:inline-grid;place-items:center;border-radius:50%;font-size:14px}
.done{border-color:#008573;color:#006e64}.wait{border-color:#d69237;color:#925310}.wait i{background:#fff1d7}
.code{font:14px/1.5 ui-monospace,monospace;user-select:all;overflow-wrap:anywhere;padding:11px 14px;background:#e6f4f1;color:#005d55;border-radius:7px}
.cards{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin:16px 0}article .row{margin-bottom:8px}
.fact{border-bottom:1px solid #edf1f3;padding:10px 0;gap:4px}.fact strong{text-align:right;font-weight:550;overflow-wrap:anywhere;min-width:0}
summary{cursor:pointer;color:#006e64;font-weight:600}details{margin-top:13px}details p{font-size:14px}section>details:first-child{margin-top:0}
ul{padding:0;margin:10px 0 0}li{display:flex;gap:13px;padding:8px 0;border-bottom:1px solid #e9eff0}li time{flex-shrink:0}
pre{white-space:pre-wrap;user-select:all;overflow-wrap:anywhere;padding:14px;background:#f3f7f8;font:14px/1.75 system-ui}footer{padding:18px 0 25px}
@media(max-width:750px){.cards{grid-template-columns:1fr}.steps{grid-template-columns:1fr 1fr;gap:12px}.step{font-size:14px;gap:6px}
h1{font-size:22px}section,article{padding:17px 16px}li{flex-direction:column;gap:0}.fact{font-size:14px}.intro{padding:18px 0}.code{font-size:13px}}
</style></head><body>
<header><div class="wrap"><div class="brand"><span class="logo">M</span>　米立 AI　${chip('ALPHA',true)}</div><small>本机维护视图　·　${localTime(r.at)} UTC+8</small></div></header>
<main><div class="intro row"><div><h1>vite-ai · 公众号执行队列</h1><p>生产环境　/　目标清单 1.0.0　·　本轮起点 ${localTime(r.since)}</p></div>${chip(planLabel(r))}</div>
<section><div class="steps">
${phase(1,'交付物一致',true)}${phase(2,'生产授权',issued&&x.expires>r.at,x.state!=='revoked')}
${steady?phase(3,'本代入库',x.received,true)+phase(4,'发送回执核对',!!pair,true):
  phase(3,'限时首报',r.shown||r.manual||x.trial&&x.received,x.trial&&!x.received)+phase(4,x.state==='revoked'?'撤权复核':'常驻入库',false,x.state==='revoked')}
</div>
<div class="row"><h3>下一步　${action}</h3>${command?`<code class="code">${command}</code>`:''}</div><p>${description}</p>
</section>
<div class="cards"><article><div class="row"><h2>vite-ai · 发送</h2>${chip(steady?(pair?'取证时已启用':'本代回执待核对'):state)}</div>
${pair?line('发送序号 / 当时待发',pair.sequence+' / 0')+line('观测时间',short(pair.observedAt))+
  line('mily-os 入库',short(pair.receivedAt))+line('vite-ai 确认',short(pair.acknowledgedAt))+
  line('回执核对时间',short(pair.at))+'<p>仅证明该次数据入库。任务执行结果和主服务性能分别评估。</p>':''}
${steady?'<details><summary>现场性能记录 · '+short(a?.at)+'</summary>':''}
${line('候选版本','v1.8.1 · 实装未确认')}
${r.manual?line('人工回执 · 最后确认',short(r.manual.ackAt))+line('确认入库 / 待发送',r.manual.count+' / 0'):''}
${line('现场复查工具','v1.1 · '+short(a?.at))}
${blocked?line('保护原因',io.reasons.map(k=>reasons[k]).join('、')):''}
${io?line('I/O 等待 / 峰值',(io.io??'未知')+'% / '+(io.peak??'未知')+'%')+line('可用空间 / 空闲 inode',(io.space??'未知')+' MiB / '+(io.inode??'未知')+'%'):''}
${a?line('专用账号',a.account==='absent'?'尚未建立':a.account==='present'&&!a.issues.includes('permissions')?'已核对最小权限':'待核对'):''}
${a?.recentV1?line('最近三轮基础采集',a.recentV1.lastThree?'取证时连续成功':'未全部确认')+
  line('最近一轮双路入库 / live',(a.recentV1.dualStored?'已确认':'未确认')+' / '+({pass:'通过',fail:'失败'}[a.recentV1.live]??'未知')):''}
${a?line('业务请求样本',a.sample?(a.sample.requests??'未知')+' 次 · '+a.sample.complete+' / 9 分钟充足':'尚未取得'):''}
<p>${blocked?'先让主服务使用资源。压力恢复后复查一次，无需连续登录。':'不在生产补流量。样本不足时保留未知。'}</p>
<details><summary>查看现场核对范围</summary><p>${io?.stop==='columns'?'在读取列信息之前停止。后续的索引、心跳、权限和连接池没有完整结果，这些项目合并为一次保护暂停。':'进程、索引、心跳、权限、写入者与自然流量要分别确认。'}</p>
${io?.stop?line('暂停位置',io.stop)+line('同次等待复测',io.waits+' 次'):''}
${a?line('连接池日志覆盖',a.connectionPool.covered+' / 9 分钟')+line('已知写入者',a.writers==='none_seen'?'未发现冲突':'待确认'):''}
</details>${steady?'</details>':''}</article>
<article><div class="row"><h2>mily-os · 接收</h2>${chip(planLabel(r))}</div>
${issued?line('授权轮次 / 到期','第 '+x.generation+' 轮 · '+short(x.expires))+line('平台最近入库时间',r.display?.at>b?.at||r.manual?.ackAt>b?.at?'待刷新':short(Math.max(x.last??0,r.shown?.at(-1)?.receivedAt??0)))+
  (r.shown?.at(-1)?.receivedAt>b?.at||r.display?.at>b?.at||r.manual?.ackAt>b?.at?line('已用 / 剩余点数（UTC）','新回执后待刷新'):line('取证时已用 / 剩余点数（UTC）',x.used+' / '+x.remaining)):''}
${r.shown?r.shown.map(m=>line('产品总览 · 回执 '+m.sequence,short(m.receivedAt))).join('')+'<p>三轮均为部分有效，任务最近成功未知。</p>':''}
${line('平台版本',r.release)}
${line('最近取证',short(b?.at))}
${line('主机 / 应用保留记录',b?.streams.map(s=>s.rows).join(' / ')||'未知')}
${line('双路自然归档',archive)}
${line('测试清单 1.2.0',checked?'曾认证读回':'待核对')}
${line('升级副本隔离恢复',r.restore?r.restore.databases+' 个数据库 · '+r.restore.archives+' 份归档已核对':'待验证')}
${line('正式验收','待确认 · HOLD')}
${line('常驻验收 · 全天观察',dayLabel(r.day))}
<p>${proof?'已保留 '+proof.files+' 份归档，抽验 '+proof.rows+' 行。':'归档仍待同一启动内的有效记录。'}${proof?.origin==='earlier'?'本次可见日志较短，已对照 '+short(proof.observedAt)+' 的记录。':''}</p>
<details><summary>查看全天观察与恢复边界</summary><p>按取证时刻统计，跨版本的历史记录不计为当前进程时长。无需为累计时间反复登录。隔离验证不证明异地接管能力。${r.restore?'副本时间 '+localTime(r.restore.backup)+'，验证时间 '+localTime(r.restore.at)+'。':''}</p></details></article></div>
<section><details><summary>本轮时间线　·　${pairing}</summary><p>保留取证时的结果。${r.pairedNow?'生成时两份性能记录在 180 秒内。':'缺少同时有效的性能记录。'}性能复查和发送回执分别核对。</p><ul>${log.map(e=>item(e.at,e.text)).join('')}</ul></details>
<details><summary>交给 vite-ai 的脱敏摘要</summary><pre>${esc(summary)}</pre></details>
<details><summary>正式发布还需什么</summary><p>${steady?'按当前版本核对全天运行质量、容量、自然归档与隔离恢复。单条回执不能证明持续稳定。':'先由双方确认性能、容量、隔离恢复、值守与停发安排。专项批准后仅首项限时 30 分钟，不自动续期。常驻另查同进程全天质量与阶段验收。'}</p><p>同一启动的旧轮换记录只用于进度解释。原始检查保留在本机，不替代授权或恢复证明。</p></details></section>
<footer>仅展示已读取的个人工作区记录。测试数据不计入生产。此页离线，不连接主机，不执行命令。</footer></main></body></html>`;
}
