import {icon} from './icons.js';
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
const seriesKey=c=>JSON.stringify([c.resourceKey,c.definitionId,c.definitionVersion,c.dimensions]);
function focusSeries(root,target){
  if(!target)return;
  const detail=[...root.querySelectorAll('details')].find(d=>d.dataset.series===target);
  if(!detail)return;
  detail.querySelector('summary').focus({preventScroll:true});
  detail.closest('article').scrollIntoView({block:'center'});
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
  evidence.dataset.series=seriesKey(c);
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
  summary.append(el('h2',null,'当前指标计划'),el('p','caption',data.scope.businessId+' / '+data.scope.environment+
    ' · 业务健康未知'));
  if(data.scope.environment==='production'&&checks.some(c=>c.definitionId==='wechat_execution'))
    summary.append(el('p','caption','仅统计到期任务，零积压不代表已发表。'));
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

// A compact projection of the same authorized series. Never substitute zero for a missing value.
export function businessReading(c) {
  const v=c.value;
  if(!['fresh','partial'].includes(c.quality)||!v)
    return ['未知',c.quality==='no_samples'?'本窗口没有样本':'等待有效上报'];
  const count=n=>Number.isSafeInteger(n)&&n>=0;
  if(c.template==='ratio.v1') {
    if(!count(v.total)||!v.total||!count(v.failed)||!count(v.unknown)||v.failed+v.unknown>v.total||
       !Number.isFinite(v.ratio)||v.ratio<0||v.ratio>1)throw Error('invalid_ratio');
    return [(v.ratio*100).toFixed(2)+'%',v.total+' 个样本 · 失败 '+v.failed+' · 未知 '+v.unknown,
      time(v.windowStart)+' 至 '+time(v.windowEnd)];
  }
  const waiting=count(v.oldestPendingAgeSeconds)?v.oldestPendingAgeSeconds+' 秒':'未知';
  return [count(v.backlog)?'积压 '+v.backlog+' 条':'积压未知','最久等待 '+waiting,
    '心跳 '+time(v.lastHeartbeatAt),'最近成功 '+time(v.lastSuccessAt)];
}

// Full series and independent notification evidence keep their own access deadlines.
function mini(c,title,target){
  const part=el('article','resource-card mini');
  const heading=el('div','line'),name=el('button','metric-name',title);
  name.type='button';
  name.prepend(icon(c.definitionId==='bot_delivery'?'bot':'queue'));
  name.dataset.view=target;
  name.dataset.target=seriesKey(c);
  heading.append(name,el('span','quality q-'+c.quality,labels[c.quality]));
  part.append(heading);
  const [value,...detail]=businessReading(c);
  const line=el('div','mini-line');
  if(c.template==='ratio.v1'&&c.definitionId==='bot_delivery')line.append(el('span','caption','投递率'));
  line.append(el('strong','business-reading',value),el('span','caption',detail[0]));
  part.append(line);
  const dims=Object.entries(c.dimensions??{}).map(([k,v])=>k+' = '+v);
  if(dims.length)part.append(el('span','caption',dims.join(' · ')));
  if(c.receivedAt!=null){
    const stamp=el('span','business-time','接收 '+time(c.receivedAt));
    const row=el('div','mini-meta');
    row.append(stamp);
    for(const d of detail.slice(1))row.append(el('span','caption',d));
    part.append(row);
  }
  return part;
}
export function renderBusiness(root,data,checks){
  const list=checks.slice(0,4).map(c=>mini(c,c.name,'resources'));
  if(!list.length)list.push(el('p','caption','暂无可见业务指标'));
  if(checks.length>4)list.push(el('span','caption','另有 '+(checks.length-4)+' 项可查看'));
  if(['test','staging'].includes(data.scope.environment))list.push(el('span','caption','测试数据，仅供联调'));
  root.replaceChildren(...list);
}
export function notification(data){
  const p=data.platform.robot;
  if(!p)return null;
  const name='企微机器人自动通知';
  if(p.quality==='missing'&&p.value===null&&!p.definitionId)return {name,quality:'missing',dimensions:{},value:null};
  if(p.definitionId!=='bot_delivery'||p.resourceKey!=='wecom-bot-notify'||p.template!=='ratio.v1'||
     !Object.hasOwn(labels,p.quality))throw Error('invalid_notification');
  if(['partial','fresh','no_samples'].includes(p.quality)&&
    (!stamped(p.expiresAt)||p.expiresAt<=data.evaluatedAt))throw Error('expired_notification');
  const row={...p,name,value:['partial','fresh'].includes(p.quality)?p.value:null};
  if(row.value)businessReading(row);
  return row;
}
export function renderRobot(root,data){
  const row=notification(data);
  if(!row){root.replaceChildren();return;}
  root.replaceChildren(mini(row,row.name,'resources'));
}
export function renderRobotDetail(root,data,target){
  const row=notification(data);
  if(!row){root.replaceChildren();return;}
  const expanded=!!root.querySelector('details[open]');
  const detail=row.definitionId?card(row):el('p','caption',row.name+' · 等待首报');
  if(expanded&&row.definitionId)detail.querySelector('details').open=true;
  root.replaceChildren(el('h3','resource-title','独立授权'),detail);
  focusSeries(root,target);
}

export function watchResources(root,business,request,denied,draw=render,target) {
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
          draw(root,data,checks);
          focusSeries(root,target);
          target=undefined;
          expiry=setTimeout(paint,Math.min(nextMs,60000));
        } catch(e){failure(e);}
      }
      paint();
    } catch(e){target=undefined;failure(e);}
    if(!stopped)poll=setTimeout(update,60000);
  }
  void update();
  return ()=>{
    stopped=true;controller.abort();clearTimeout(poll);clearTimeout(expiry);root.replaceChildren();
  };
}
