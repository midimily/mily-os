// A point-in-time rendering of the server-authorized projection. No token, script,
// network request, user-authored markup or locally inferred health classification.
const encode=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const labels={fresh:'数据有效',missing:'尚无证据',clock_skew:'时间异常',expired:'证据过期',partial:'部分有效',no_samples:'零样本'};
const names={backlog:'积压数量',oldestPendingAgeSeconds:'最长等待（秒）',lastSuccessAt:'最近成功',
  lastHeartbeatAt:'最近心跳',ratio:'比例',total:'样本数',unknown:'结果未知',failed:'失败数',windowStart:'窗口开始',windowEnd:'窗口结束'};
const time=value=>value===null?'未知':new Date(value).toISOString().replace('T',' ').slice(0,19);
const field=(key,value)=>'<div><dt>'+encode(key)+'</dt><dd>'+encode(value)+'</dd></div>';
function card(c) {
  const entries=Object.entries(c.value??{}).filter(([key])=>Object.hasOwn(names,key));
  return `<article><header><strong>${encode(c.name)}</strong><span>${encode(labels[c.quality]??'未知')}</span></header>
    <small>${encode(c.definitionId)} · ${encode(c.definitionVersion)} · ${encode(c.template)}</small>
    <p>${Object.entries(c.dimensions).map(([key,value])=>encode(key)+' = '+encode(value)).join(' · ')}</p>
    <dl>${entries.map(([k,v])=>field(names[k],v===null?'未知':k==='ratio'?(100*v).toFixed(2)+'%':
      /At$|^window/.test(k)?time(v):v)).join('')}</dl>
    <footer>接收 ${time(c.receivedAt)} · 到期 ${time(c.expiresAt)}</footer>
    <details><summary>查看证据编号</summary><code>${encode(c.evidenceId??'暂无')}</code></details></article>`;
}
export function dashboard(view) {
  const groups=Map.groupBy(view.checks,c=>c.resourceKey);
  const c=view.coverage;
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>米立 AI · 资源指标</title>
<style>
body{margin:4vw auto;max-width:1080px;padding:0 5%;font:16px/1.6 system-ui;color:#16333f;background:#f4f8f8;overflow-wrap:anywhere}
header,dl div{display:flex;justify-content:space-between;gap:1rem;flex-wrap:wrap;align-items:center}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr));gap:16px}
article{background:white;border:1px solid #d5e1e4;border-radius:14px;padding:24px;min-width:0}
strong{font-size:20px}span{padding:3px 9px;background:#eef1f5;border-radius:6px;color:#415765}small,footer{color:#526877}
b{color:#006e64}details{margin-top:12px;color:#006e64;font-size:14px}summary{cursor:pointer}code{color:#526877}dd{margin:0;font-variant-numeric:tabular-nums}dl div{padding:8px 0;border-bottom:1px solid #eef1f5}
</style><body><header><b>米立 AI　/　资源指标</b><span>业务健康未知</span></header>
<h1>${encode(view.scope.businessId)} / ${encode(view.scope.environment)}</h1>
<p>有效 ${c.fresh} / ${c.expected}　部分有效 ${c.partial}　过期 ${c.expired}　零样本 ${c.noSamples}　缺失 ${c.missing}　时间异常 ${c.clockSkew}</p>
<small>授权快照 · ${time(view.evaluatedAt)} UTC · 重新请求以更新数据</small>
${[...groups].map(([resource,checks])=>'<h2>'+encode(resource)+'</h2><main>'+checks.map(card).join('')+'</main>').join('')||'<p>当前授权范围没有生效的检查项。</p>'}
</body></html>`;
}
