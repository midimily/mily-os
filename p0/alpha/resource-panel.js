// Render only the server-authorized projection. Never combine v2 series with
// the 12 v1 checks, infer health from a ratio, or carry data across sessions.
const labels={fresh:'数据完整',partial:'部分有效',missing:'尚无证据',expired:'已过期',
  clock_skew:'时间异常',no_samples:'零样本'};
const stamped=n=>Number.isSafeInteger(n)&&n>=0&&n<=8640000000000000;
const time=n=>stamped(n)?new Date(n).toLocaleString('zh-CN',{hour12:false,month:'2-digit',
  day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}):'未知';
function el(tag,cls,text) {
  const e=document.createElement(tag);
  if(cls)e.className=cls;
  if(text!==undefined)e.textContent=text;
  return e;
}

export function resourceView(data,business,elapsed) {
  if(!data||data.scope?.businessId!==business.id||data.scope?.environment!==business.environment||
     data.health!=='unknown'||!stamped(data.evaluatedAt)||!stamped(data.authorizationExpiresAt)||
     !Number.isSafeInteger(elapsed)||elapsed<0||typeof data.planRevision!=='string'||
     !/^[0-9a-f]{64}$/.test(data.planRevision)||!Array.isArray(data.checks)||data.checks.length>256||
     data.coverage?.expected!==data.checks.length)throw Error('invalid_projection');
  const now=data.evaluatedAt+elapsed;
  if(now>=data.authorizationExpiresAt)throw Error('activation_expired');
  let deadline=data.authorizationExpiresAt;
  const checks=data.checks.map(row=>{
    if(!Object.hasOwn(labels,row.quality)||!['task.v1','ratio.v1'].includes(row.template)||
       !row.name||!row.definitionId||!row.definitionVersion||!row.resourceKey)throw Error('invalid_series');
    if(!['fresh','partial','no_samples'].includes(row.quality))return {...row,value:null};
    if(!stamped(row.expiresAt)||(row.quality!=='no_samples'&&!row.value))throw Error('invalid_expiry');
    if(now>=row.expiresAt)return {...row,value:null,quality:'expired'};
    deadline=Math.min(deadline,row.expiresAt);
    return row.quality==='no_samples'?{...row,value:null}:row;
  });
  return {checks,nextMs:deadline-now};
}

function stat(list,label,value) {
  const item=el('div');
  item.append(el('dt',null,label),el('dd',null,value??'未知'));
  list.append(item);
}
function card(c) {
  const part=el('article','card resource-card');
  const line=el('div','line');
  line.append(el('h2',null,c.name),el('span','quality q-'+c.quality,labels[c.quality]));
  const dims=Object.entries(c.dimensions).map(([k,v])=>k+' = '+v);
  const caption=[c.definitionId,'v'+c.definitionVersion,...dims].join(' · ');
  part.append(line,el('div','caption',caption));
  const v=c.value;
  if(v) {
    const fields=el('dl','resource-values');
    if(c.template==='task.v1'){
      stat(fields,'最近心跳',time(v.lastHeartbeatAt));
      stat(fields,'最近成功',time(v.lastSuccessAt));
      stat(fields,'当前积压',v.backlog);
      stat(fields,'最长等待',v.oldestPendingAgeSeconds==null?'未知':v.oldestPendingAgeSeconds+' 秒');
    } else {
      const result=el('div','ratio-summary');
      result.append(el('strong',null,(v.ratio*100).toFixed(2)+'%'),
        el('span','caption',time(v.windowStart)+' 至 '+time(v.windowEnd)));
      part.append(result);
      stat(fields,'样本总数',v.total);
      stat(fields,'失败',v.failed);
      stat(fields,'结果未知',v.unknown);
    }
    part.append(fields);
  } else {
    const reason={no_samples:'本窗口没有样本，无法计算比例。',expired:'证据已过期，等待新上报。',
      clock_skew:'观测时间异常，请核对采集时钟。',missing:'尚未收到可用的指标值。'};
    part.append(el('p','resource-empty',reason[c.quality]));
  }
  const evidence=el('details');
  evidence.dataset.series=JSON.stringify([c.resourceKey,c.definitionId,c.definitionVersion,c.dimensions]);
  evidence.append(el('summary',null,'查看证据与有效期'),el('p','caption','观测 '+time(c.observedAt)+
    ' · 接收 '+time(c.receivedAt)+' · 到期 '+time(c.expiresAt)),el('code',null,c.evidenceId??'暂无证据编号'));
  part.append(evidence);
  return part;
}

function render(root,data,checks) {
  const opened=new Set([...root.querySelectorAll('details[open]')].map(x=>x.dataset.series));
  const groups=new Map();
  for(const row of checks){
    if(!groups.has(row.resourceKey))groups.set(row.resourceKey,[]);
    groups.get(row.resourceKey).push(row);
  }
  const fresh=checks.filter(x=>x.quality==='fresh').length;
  const partial=checks.filter(x=>x.quality==='partial').length;
  const header=el('section','card resource-heading');
  const summary=el('div');
  summary.append(el('h2',null,'已授权资源'),el('p','caption','业务健康未知 · 资源指标单独统计，不计入产品总览。'));
  header.append(summary);
  const stats=el('dl','resource-counts');
  stat(stats,'资源',groups.size);
  stat(stats,'完整',fresh+' / '+checks.length);
  stat(stats,'部分有效',partial);
  stat(stats,'缺少有效值',checks.length-fresh-partial);
  header.append(stats);
  const nodes=[header];
  if(!groups.size)nodes.push(el('p','resource-empty','当前计划没有可见指标。'));
  for(const [resource,rows] of groups) {
    nodes.push(el('h3','resource-title',resource));
    const grid=el('div','resource-grid');
    for(const row of rows)grid.append(card(row));
    nodes.push(grid);
  }
  nodes.push(el('p','fineprint','计划 '+data.planRevision.slice(0,12)+' · 评估于 '+time(data.evaluatedAt)+
    ' · 浏览器本地时间 · 每 60 秒更新'));
  root.replaceChildren(...nodes);
  for(const detail of root.querySelectorAll('details'))detail.open=opened.has(detail.dataset.series);
}

export function watchResources(root,business,request,denied) {
  let stopped=false,poll,expiry;
  const controller=new AbortController();
  root.textContent='正在读取资源指标…';
  function failure(error) {
    clearTimeout(expiry);
    if(stopped)return;
    if(error.status===401){denied();return;}
    root.textContent=[403,404,409].includes(error.status)||error.message==='activation_expired'?
      '资源授权或计划已变更，请刷新后重试。':'读取失败，当前数据未知。请刷新或等待自动更新。';
  }
  async function update() {
    const start=performance.now(),wall=Date.now();
    try {
      const data=await request(controller.signal);
      if(stopped)return;
      clearTimeout(expiry);
      function paint() {
        if(stopped)return;
        try {
          const elapsed=Math.ceil(Math.max(performance.now()-start,Date.now()-wall));
          const {checks,nextMs}=resourceView(data,business,elapsed);
          render(root,data,checks);
          expiry=setTimeout(paint,Math.min(nextMs,60000));
        } catch(e){failure(e);}
      }
      paint();
    } catch(e){failure(e);}
    if(!stopped)poll=setTimeout(update,60000);
  }
  void update();
  return ()=>{
    stopped=true;controller.abort();clearTimeout(poll);clearTimeout(expiry);root.replaceChildren();
  };
}
