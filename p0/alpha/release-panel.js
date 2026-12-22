// Render only the already fenced diagnostics response for the selected environment.
// A receipt proves delivery for a plan. It carries no sender binary version.
const caption={fresh:'有效',partial:'部分有效',empty_sample:'样本缺值',no_samples:'零样本',
  awaiting_first:'待首报',overdue:'首报超时',expired:'已过期',clock_skew:'时钟异常',revoked:'已撤权'};
const stamp=t=>Number.isSafeInteger(t)&&t>0?new Date(t+28800000).toISOString().slice(0,19).replace('T',' '):'暂无';
const validTime=(t,now)=>Number.isSafeInteger(t)&&t>0&&t<=now;
const current=(s,start,now)=>validTime(s.receivedAt,now)&&s.receivedAt>=start&&
  validTime(s.observedAt,now)&&s.observedAt>=start&&Number.isSafeInteger(s.expiresAt)&&s.expiresAt>now;

export function rolloutState({extension:x,evaluatedAt:now}){
  const step=(state,title,action,details={})=>({state,title,action,...details});
  if(!x)return step('hidden','当前环境暂无可见计划','请平台维护人核对当前环境的业务指标授权。无需重新发布平台。');
  if(!x.utcPoints||!x.plan||!x.planRevision)return step('limited','当前权限仅能查看部分记录','请由具备完整计划读取权限的维护人核对发布进度。');
  if(!validTime(x.plan.activatedAt,now)||!Number.isSafeInteger(x.authorizationExpiresAt)||x.authorizationExpiresAt<=now||
    x.registration!=='enabled'||!x.series.length||x.series.some(s=>s.state==='revoked'||s.state==='clock_skew'))
    return step('review','计划状态待核对','请先检查授权有效期、范围和两端时钟，再判断是否需要处理发送端。');
  const start=x.plan.activatedAt;
  const received=x.series.filter(s=>validTime(s.receivedAt,now)&&s.receivedAt>=start);
  const fresh=x.series.filter(s=>s.state==='fresh'&&current(s,start,now));
  const details={revision:x.plan.revision,plan:x.planRevision,activatedAt:start,received:received.length,
    total:x.series.length,fresh:fresh.length,last:received.length?Math.max(...received.map(s=>s.receivedAt)):null};
  if(!Number.isSafeInteger(x.utcPoints.remaining)||x.utcPoints.remaining<=0||
    !Number.isSafeInteger(x.utcPoints.used)||x.utcPoints.used<0)
    return step('quota','上报额度待核对','请先核对平台日额度与时钟，暂缓重试。',details);
  if(x.lastRejection?.at>=start&&x.lastRejection.at>(details.last??0))
    return step('review','最近一次上报被拒绝','请在接入诊断查看拒绝原因，保留原批次。',details);
  if(x.series.some(s=>['expired','overdue'].includes(s.state)))
    return step('late','业务回执逾期','请项目维护人核对采集保护、发送调度和待发队列。',details);
  if(!received.length)return step('waiting','等待本轮首报','请项目维护人核对已批准的发送窗口和计划版本，未获批准时保持关闭。',details);
  if(fresh.length!==x.series.length)return step('partial','已收到上报，证据尚不完整','仅需核对缺项，已入库的批次无需重发。',details);
  return step('received','本轮业务指标均有有效回执','请按计划观察后续周期。上报有效不代表业务执行成功。',details);
}

function node(tag,cls,text){
  const el=document.createElement(tag);
  if(cls)el.className=cls;
  if(text!==undefined)el.textContent=text;
  return el;
}
function item(card,label,value){
  const line=node('div','roll-item');
  line.append(node('span','caption',label),node('strong',null,value));
  card.append(line);
}
function card(label,title){
  const el=node('article','card roll-end');
  const h=node('h2');
  h.append(node('span','roll-letter',label),document.createTextNode(title));
  el.append(h);
  return el;
}
export function displayRollout(root,data){
  const r=rolloutState(data);
  const release=document.querySelector('footer.build code')?.textContent||'本地构建';
  const scope=data.scope.businessId+' / '+data.scope.environment;
  const head=node('section','card diag-wide roll-head');
  const title=node('div','line');
  title.append(node('h2',null,r.title),node('span','count '+(r.state==='received'?'pass':'unknown'),scope));
  head.append(title,node('p','explanation',r.action));
  const path=node('ol','roll-path');
  const project=data.scope.businessId;
  for(const [index,text] of ['mily-os 计划可见',project+' 首报入库','各项回执有效'].entries()){
    const done=[!!r.plan,r.received>0,r.state==='received'][index];
    const step=node('li',done?'seen':'');
    step.append(node('span',null,done?'✓':index+1),document.createTextNode(text));
    path.append(step);
  }
  head.append(path);
  const a=card('↑',project+' · 发送'),b=card('↓','mily-os · 接收');
  item(a,'最近业务回执',stamp(r.last));
  item(a,'本轮收到 / 计划项数',r.plan?r.received+' / '+r.total:'待核对');
  item(a,'发送程序版本','回执未提供');
  a.append(node('p','caption','基础检查 '+data.coverage.fresh+' / '+data.coverage.applicable+' 有效。'));
  item(b,'平台 Release ID',release);
  item(b,'清单版本',r.revision??'暂无可见版本');
  item(b,'本轮计划生效',stamp(r.activatedAt));
  if(r.plan){
    item(b,'本轮授权到期',stamp(data.extension.authorizationExpiresAt));
    const left=data.extension.authorizationExpiresAt-data.evaluatedAt;
    if(left>0&&left<=7*86400000)b.append(node('p','diag-reject','授权不足一周，请提前轮换凭据，避免上报中断。'));
    const {remaining,used}=data.extension.utcPoints;
    item(b,'今日已用 / 剩余点数（UTC）',Number.isSafeInteger(used)&&Number.isSafeInteger(remaining)?
      used+' / '+remaining:'待核对');
  }
  b.append(node('p','caption',r.plan?'计划标识 '+r.plan.slice(0,12)+'':'当前登录范围未提供完整计划。'));
  const summary=node('article','card diag-wide roll-summary');
  const bar=node('div','line');
  bar.append(node('h2',null,'本轮交接'),node('span','caption','更新于 '+stamp(data.evaluatedAt)+' UTC+8'));
  summary.append(bar);
  if(r.plan)for(const s of data.extension.series){
    const text=validTime(s.receivedAt,data.evaluatedAt)&&s.receivedAt>=r.activatedAt?
      (caption[s.state]??'未知')+' · '+stamp(s.receivedAt):'暂无本轮回执';
    item(summary,s.name,s.state==='fresh'&&!current(s,r.activatedAt,data.evaluatedAt)?'本轮证据待核对':text);
  }
  const copy=node('button','roll-copy','复制脱敏摘要');
  copy.type='button';
  const message=[scope,'mily-os '+release,project+' 版本未上报',r.plan?'清单 '+r.revision+' · 计划 '+r.plan.slice(0,12):'计划待核对',
    r.title,r.plan?'有效 '+r.fresh+'/'+r.total:'',stamp(data.evaluatedAt)+' UTC+8'].filter(Boolean).join(' | ');
  const fallback=node('p','caption',message);
  fallback.hidden=true;
  copy.onclick=async()=>{
    if(!root.contains(copy))return;
    try{await navigator.clipboard.writeText(message);copy.textContent='已复制';}
    catch{fallback.hidden=false;copy.textContent='请手动复制下方摘要';}
  };
  summary.append(copy,fallback);
  root.replaceChildren(head,a,b,summary,node('p','diag-wide fineprint','时间为 UTC+8 · 每分钟刷新'));
}
