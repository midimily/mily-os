import {watchTrends} from './trend-panel.js';
import {watchUsage} from './usage-panel.js';
import {hashPassword} from 'p0-password';
import {watchProduct} from './product-panel.js';
import {watchDiagnostics} from './diagnostic-panel.js';
import {watchResources,renderBusiness} from './resource-panel.js';
const $=id=>document.getElementById(id),pending='mily.alpha.logoutAll';
let generation=0,timer,busy=false,session,stopProduct,preferred,preferredView;
async function api(path,method='GET',body,extra={},signal){
 const response=await fetch('/monitor/api/'+path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(6000)]):AbortSignal.timeout(6000),headers:{'X-Mily-Request':'monitor',...(body?{'Content-Type':'application/json'}:{}),...extra},...(body?{body:JSON.stringify(body)}:{})});
 if(!response.ok){const error=new Error('request_failed');error.status=response.status;throw error}return response.json();
}
function clear(){
 $('usage-panel').hidden=true;
 stopProduct?.();stopProduct=undefined;$('overview').hidden=true;$('business-metrics').hidden=true;
 $('resource-panel').hidden=true;$('diagnostic-panel').hidden=true;$('trend-panel').hidden=true;
 clearTimeout(timer);$('monitoring').hidden=true;$('summary').textContent='';$('checks').replaceChildren();$('snapshot-status').textContent=''}
function hide(){clear();$('picker').hidden=true;$('environment').textContent='';$('environment').hidden=true;$('list').onchange=null;
 $('resources').hidden=true;
 $('usage').hidden=true;
 for(const id of ['product','host','application','synthetic','resources','diagnostics','insights','trends','usage','rollout'])$(id).onclick=null;
 $('list').replaceChildren();$('businesses').hidden=true;$('identity').textContent='';for(const id of ['login-form','logout','logout-all','retry','leave'])$(id).hidden=true}
function changed(){preferred=undefined;localStorage.setItem('mily.alpha.session.changed',crypto.randomUUID())}
async function action(fn){if(busy)return;busy=true;document.querySelectorAll('button,select').forEach(b=>b.disabled=true);try{await fn()}finally{busy=false;document.querySelectorAll('button,select').forEach(b=>b.disabled=false)}}
function denied(){
 ++generation;hide();session=undefined;preferred=undefined;
 $('status').textContent='会话或业务授权已失效，请刷新。';
}
function choose(b, kind='product'){
 $('resources').hidden=b.resourceMetrics!==true;
 if(kind==='resources'&&$('resources').hidden)kind='product';
 $('usage').hidden=b.platformUsage!==true;
 if(kind==='usage'&&$('usage').hidden)kind='product';
 $('scope-note').hidden=['resources','diagnostics','insights','usage','rollout'].includes(kind);
 preferredView=kind;
 $('environment').textContent=b.environment;$('environment').hidden=false;
 preferred=b.id+'/'+b.environment;
 for(const button of document.querySelectorAll('nav button'))button.setAttribute('aria-pressed',String(button.id===kind));
 if(kind==='usage'){
  ++generation;clear();$('usage-panel').hidden=false;
  stopProduct=watchUsage($('usage-panel'),signal=>api('platform/ai-usage','GET',undefined,{},signal),denied);
  return;
 }
 if(kind==='trends'){
  ++generation;clear();$('trend-panel').hidden=false;
  const path='businesses/'+encodeURIComponent(b.id)+'/'+encodeURIComponent(b.environment)+'/trends/';
  stopProduct=watchTrends($('trend-panel'),b,(range,signal)=>api(path+range,'GET',undefined,{},signal),denied);
  return;
 }
 if(kind==='diagnostics'||kind==='insights'||kind==='rollout'){
  ++generation;clear();$('diagnostic-panel').hidden=false;
  const path='businesses/'+encodeURIComponent(b.id)+'/'+encodeURIComponent(b.environment)+'/diagnostics';
  stopProduct=watchDiagnostics($('diagnostic-panel'),b,signal=>api(path,'GET',undefined,{},signal),denied,kind==='insights',kind==='rollout');
  return;
 }
 if(kind==='resources'){
  ++generation;clear();$('resource-panel').hidden=false;
  const path='businesses/'+encodeURIComponent(b.id)+'/'+encodeURIComponent(b.environment)+'/resources';
  stopProduct=watchResources($('resource-panel'),b,signal=>api(path,'GET',undefined,{},signal),denied);
  return;
 }
 if(kind!=='product')return action(()=>snapshot(b,kind==='synthetic'?'monitoring':kind));
 ++generation;clear();$('overview').hidden=false;
 const base='businesses/'+encodeURIComponent(b.id)+'/'+encodeURIComponent(b.environment)+'/';
 const product=watchProduct($('overview'),b,signal=>api(base+'overview','GET',undefined,{},signal),denied);
 let metrics;
 if(b.resourceMetrics===true){
  const panel=$('business-metrics');
  panel.hidden=false;
  metrics=watchResources(panel,b,signal=>api(base+'resources','GET',undefined,{},signal),denied,
   (root,data,checks)=>renderBusiness(root,data,checks,()=>$('resources').click()));
 }
 stopProduct=()=>{product();metrics?.()};
}
function selectBusiness(businesses){
 const list=$('list');
 if(!businesses.length){$('status').textContent='当前账号没有授权业务。';return}
 for(const b of businesses){
  const label=b.id+'/'+b.environment;
  list.add(new Option(b.id+' / '+b.environment+(b.name===b.id?'':' · '+b.name),label));
 }
 const options=[...list.options];
 const selected=options.find(o=>o.value===preferred)??options.find(o=>o.value==='vite-ai/production')
   ??options.find(o=>o.value.endsWith('/production'))??options[0];
 list.value=selected.value;
 $('businesses').hidden=false;$('picker').hidden=false;
 list.onchange=()=>choose(businesses[list.selectedIndex],preferredView==='rollout'?'rollout':'product');
 for(const button of document.querySelectorAll('nav button'))button.onclick=()=>choose(businesses[list.selectedIndex],button.id);
 choose(businesses[list.selectedIndex],selected.value===preferred&&['resources','diagnostics','insights','trends','usage','rollout'].includes(preferredView)?preferredView:'product');
}
async function load(){const g=++generation;hide();session=undefined;if(sessionStorage.getItem(pending)){$('status').textContent='全部设备退出尚未确认，请重试。';$('retry').hidden=false;return}
 try{const s=await api('session'),{businesses}=await api('businesses');if(g!==generation)return;session=s;$('identity').textContent=`当前账号：${s.subject}`;$('status').textContent='已连接监控会话';$('logout').hidden=false;$('logout-all').hidden=false;if(!document.hidden)selectBusiness(businesses);
 }catch(e){if(g!==generation)return;hide();$('status').textContent=e.status===401?'请使用内部账号登录':'监控服务暂不可用，请重试。';$('login-form').hidden=e.status!==401}
}
async function snapshot(b,kind='monitoring'){const host=kind==='host',application=kind==='application',g=++generation,start=performance.now();clear();$('monitoring').hidden=false;$('snapshot-status').textContent='正在读取…';
 const expired=()=>{if(g!==generation)return;clear();$('monitoring').hidden=false;$('snapshot-status').textContent='快照已过期，当前状态未知。请重新查看。'};
 try{const r=await api(`businesses/${encodeURIComponent(b.id)}/${encodeURIComponent(b.environment)}/${kind}`);if(g!==generation)return;
 if(r.scope?.businessId!==b.id||r.scope?.environment!==b.environment||r.dataMode!==(host?'installed_host':application?'installed_application':'synthetic')||(host&&r.summaryScope!=='host-only')||(application&&r.summaryScope!=='configured-application-only'))throw new Error('invalid_snapshot');
 const fresh=r.checks.filter(c=>c.reason==='fresh'),remaining=fresh.length?Math.min(...fresh.map(c=>Math.min(c.observedAt,c.receivedAt)+c.ttlMs-r.evaluatedAt))-(performance.now()-start):null;
 if(remaining!==null&&(!Number.isFinite(remaining)||remaining<=0)){expired();return}
 $('snapshot-status').textContent=application?'仅反映已配置的主服务与指定任务；不代表所有任务、MySQL 实例或最终业务结果正常。':host?'安装上报的主机指标；仅反映主机资源，不代表应用或任务正常。':'合成验证数据，不代表线上业务状态。';
 $('summary').textContent=`${b.name} · ${host?'主机资源：':application?'已配置服务与任务：':''}${{healthy:'正常',degraded:'降级',unavailable:'不可用',unknown:'未知'}[r.health]??'未知'} · 有效检查 ${r.coverage.fresh}/${r.coverage.applicable}${host||application?' · 接入 '+({not_connected:'未接入',enabled:'已登记',revoked:'已撤销',not_adapted:'未适配'}[r.source.state]??'未知'):''}`;
 if(application){const source=document.createElement('li');source.textContent=`主服务 ${r.source.serviceUnit??'未配置'} · 指定任务 ${r.source.taskKey??'未配置'} · 服务重启计数 ${fresh.some(c=>c.checkId==='service')?r.source.restarts??'未知':'未知'}`;$('checks').append(source)}
 for(const c of r.checks){const li=document.createElement('li');li.textContent=`${c.checkId}${application?' = '+(c.value==='unknown'?'unknown':c.reason!=='fresh'||c.value===null?'未知':['task-heartbeat','task-success'].includes(c.checkId)?new Date(c.value).toLocaleString('zh-CN'):String(c.value))+' · 来源 '+c.sourceReason:''}${host?' = '+(c.reason!=='fresh'||c.value===null?'未知':c.checkId==='uptime'?c.value+' 秒':(c.value*100).toFixed(1)+'%'):''}：${{pass:'通过',fail:'失败',unknown:'未知',not_applicable:'不适用'}[c.status]??'未知'} · ${c.reason} · TTL ${c.ttlMs/1000} 秒 · 采集 ${c.observedAt===null?'暂无':new Date(c.observedAt).toLocaleString('zh-CN')} · 证据 ${c.evidenceId??'暂无'}`;$('checks').append(li)}
 if(!r.checks.length)$('checks').textContent='尚未配置检查，当前状态未知。';if(remaining!==null)timer=setTimeout(expired,Math.min(remaining,2147483647));
 }catch(e){if(g!==generation)return;if([401,403,404,409].includes(e.status))return denied();clear();$('monitoring').hidden=false;$('snapshot-status').textContent='读取失败，当前状态未知。'}
}
$('login-form').onsubmit=e=>{e.preventDefault();void action(async()=>{const g=++generation;try{const username=$('username').value,password=$('password').value;$('password').value='';const bytes=await hashPassword(username,password);if(g!==generation)return;await api('login','POST',{username,passwordHash:Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')});changed();await load()}catch(e){if(g===generation)$('status').textContent=e.status===429?'登录尝试过多，请一分钟后重试。':'登录未完成，请核对账号或稍后重试。'}})};
$('refresh').onclick=()=>action(load);
$('logout').onclick=()=>action(async()=>{++generation;hide();try{await api('logout','POST');changed();await load()}catch{$('status').textContent='退出尚未确认，请重试。';$('logout').hidden=false}});
async function all(){const request=JSON.parse(sessionStorage.getItem(pending));if(!request)return;++generation;hide();$('status').textContent='正在确认全部设备退出…';try{const result=await api('logout-all','POST',undefined,{'X-Mily-Logout-ID':request.id,'X-Mily-Session-Ref':request.ref});if(result.status!=='complete'){$('status').textContent='全部设备退出尚未确认；后台继续重试。';$('retry').hidden=false;return}sessionStorage.removeItem(pending);changed();await load()}catch(e){$('status').textContent=e.status===401?'浏览器会话已变更，无法继续查询原退出请求。':'全部设备退出尚未确认，请重试。';$('retry').hidden=e.status===401;$('leave').hidden=e.status!==401}}
$('logout-all').onclick=()=>{if(!session||!confirm('退出当前账号的全部设备？'))return;sessionStorage.setItem(pending,JSON.stringify({id:crypto.randomUUID(),ref:session.sessionRef}));void action(all)};
$('retry').onclick=()=>action(all);
$('leave').onclick=()=>action(async()=>{sessionStorage.removeItem(pending);await load()});
window.addEventListener('storage',e=>{if(e.key==='mily.alpha.session.changed'){preferred=undefined;void load()}});
function suspend(){
 if(!$('businesses').hidden){++generation;hide();$('status').textContent='正在确认会话…'}
}
document.addEventListener('visibilitychange',()=>{
 if(document.hidden)suspend();
 else if(!busy||session)void load();
});
window.addEventListener('pagehide',suspend);
window.addEventListener('pageshow',event=>{if(event.persisted&&!document.hidden)void load()});
await action(load);
