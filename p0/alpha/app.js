import {watchTrends} from './trend-panel.js';
import {watchUsage} from './usage-panel.js';
import {hashPassword} from 'p0-password';
import {icon} from './icons.js';
import {watchProduct,reading,labels} from './product-panel.js';
import {watchDiagnostics} from './diagnostic-panel.js';
import {watchResources,renderBusiness,renderRobot,renderRobotDetail} from './resource-panel.js';
const $=id=>document.getElementById(id),pending='mily.alpha.logoutAll';
let generation=0,timer,busy=false,session,stopProduct,preferred,preferredView;
const hosts=document.createElement('select');
hosts.id='installation';
hosts.setAttribute('aria-label','选择主机安装');
hosts.hidden=true;
$('environment').after(hosts);
let preferredHost;
const developer=$('developer'),intake=$('intake');
const shared=$('welcome')?.hasAttribute('data-shared');
function realm(beta){
 if(!shared)return;
 $('welcome').hidden=!beta;
 $('agent-kit').hidden=!beta;
 document.querySelector('.brand .alpha').textContent=beta?'邀请 Beta':'统一登录';
}
const views=[...document.querySelectorAll('nav button:not(#more)')];
for(const button of [...views,$('more'),$('refresh')])button.prepend(icon(button.id));
$('account').querySelector('summary').append(icon('down'));
$('all-metrics').append(icon('arrow'));
function menus(open=false){
  $('more').setAttribute('aria-expanded',String(open));
  $('account').open=false;
}
$('more').onclick=()=>menus($('more').getAttribute('aria-expanded')==='false');
document.addEventListener('click',e=>{
  if(!e.target.closest('nav'))$('more').setAttribute('aria-expanded','false');
  if(!e.target.closest('#account summary'))$('account').open=false;
});
document.addEventListener('keydown',e=>{
  if(e.key!=='Escape')return;
  if($('account').open)$('account').querySelector('summary').focus();
  if($('more').getAttribute('aria-expanded')==='true')$('more').focus();
  menus();
});
document.addEventListener('focusin',e=>{
  if(!e.target.closest('nav'))$('more').setAttribute('aria-expanded','false');
  if(!e.target.closest('#account'))$('account').open=false;
});
function updated(at){
  $('update').textContent=at?'更新于 '+new Date(at).toLocaleTimeString('zh-CN',{hour12:false})+' · 每分钟刷新':'';
}
async function api(path,method='GET',body,extra={},signal){
 const response=await fetch('/monitor/api/'+path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(6000)]):AbortSignal.timeout(6000),headers:{'X-Mily-Request':'monitor',...(body?{'Content-Type':'application/json'}:{}),...extra},...(body?{body:JSON.stringify(body)}:{})});
 if(!response.ok){const error=new Error('request_failed');error.status=response.status;throw error}return response.json();
}
async function readView(b,kind,signal){
 const base='businesses/'+encodeURIComponent(b.id)+'/'+encodeURIComponent(b.environment)+'/';
 const id=kind==='resources'?undefined:b.installationId;
 const path=id?'installations/'+encodeURIComponent(id)+'/':'';
 const data=await api(base+path+kind,'GET',undefined,{},signal);
 if(id&&data.installationId!==id)throw Error('invalid_installation');
 return data;
}
function clear(){
 menus();updated(null);
 if(intake)$('intake-panel').hidden=true;
 if(developer)$('developer-panel').hidden=true;
 $('dashboard').hidden=true;$('business-panel').hidden=true;$('robot').hidden=true;
 $('robot').replaceChildren();
 $('resource-robot').hidden=true;
 $('usage-panel').hidden=true;
 stopProduct?.();stopProduct=undefined;$('overview').hidden=true;$('business-metrics').hidden=true;
 $('resource-panel').hidden=true;$('diagnostic-panel').hidden=true;$('trend-panel').hidden=true;
 clearTimeout(timer);$('monitoring').hidden=true;$('summary').textContent='';$('checks').replaceChildren();$('snapshot-status').textContent=''}
function hide(){realm(false);hosts.hidden=true;hosts.onchange=null;hosts.replaceChildren();closePassword();$('account').hidden=true;$('avatar').textContent='';clear();$('picker').hidden=true;delete $('environment').dataset.env;$('environment').textContent='';$('environment').hidden=true;$('list').onchange=null;
 $('dashboard').onclick=null;
 if(intake){intake.hidden=true;intake.onclick=null;$('businesses').classList.remove('intake-only');}
 if(developer){developer.hidden=true;developer.onclick=null;}
 document.title='产品监控 · mily-os';
 $('resources').hidden=true;
 $('usage').hidden=true;
 for(const id of ['product','host','application','synthetic','resources','diagnostics','insights','trends','usage','rollout'])$(id).onclick=null;
 $('list').replaceChildren();$('businesses').hidden=true;$('identity').textContent='';for(const id of ['login-form','change-password','logout','logout-all','retry','leave'])$(id).hidden=true}
function changed(){preferred=undefined;preferredHost=undefined;localStorage.setItem('mily.alpha.session.changed',crypto.randomUUID())}
async function action(fn){if(busy)return;busy=true;document.querySelectorAll('button,select').forEach(b=>b.disabled=true);try{await fn()}finally{busy=false;document.querySelectorAll('button,select').forEach(b=>b.disabled=false)}}
function denied(){
 ++generation;hide();session=undefined;preferred=undefined;
 $('status').textContent='会话或业务授权已失效，请刷新。';
}
function choose(b, kind='product',target){
 if(kind==='intake'&&intake&&!intake.hidden){
  ++generation;clear();hosts.hidden=true;$('environment').hidden=true;$('picker').hidden=true;
  $('view-title').textContent=intake.textContent;
  document.title=intake.textContent+' · mily-os';
  preferredView=kind;
  for(const button of views)button.setAttribute('aria-pressed',String(button===intake));
  $('more').classList.add('current');
  const panel=$('intake-panel');
  panel.hidden=false;
  stopProduct=intake.mount(panel,session.sessionRef,api,denied,preferred);
  return;
 }
 if(kind==='intake')kind='product';
 $('picker').hidden=false;
 const originalBusiness=b;
 const options=b.installations??[];
 const selected=(preferred===b.id+'/'+b.environment&&options.find(h=>h.id===preferredHost))||
   options.find(h=>h.enabled)||options[0];
 hosts.hidden=!selected||kind==='resources';
 hosts.replaceChildren(...options.map(h=>new Option('主机 · '+h.id+(h.enabled?'':' · 已撤销'),h.id)));
 preferredHost=selected?.id;
 if(selected){
  hosts.value=selected.id;
  b={...b,installationId:selected.id,baseProfile:selected.baseProfile};
 }
 hosts.onchange=()=>{preferredHost=hosts.value;choose(originalBusiness,kind);};
 $('host').hidden=b.baseProfile==='none';
 $('application').hidden=b.baseProfile!==undefined&&b.baseProfile!=='application';
 $('rollout').hidden=b.baseProfile!==undefined;
 $('synthetic').hidden=b.baseProfile!==undefined;
 if($(kind).hidden&&['host','application','rollout','synthetic'].includes(kind))kind='product';
 if(developer)developer.hidden=b.developer!==true;
 if(kind==='developer'&&b.developer!==true)kind='product';
 $('resources').hidden=b.resourceMetrics!==true;
 if(kind==='resources'&&$('resources').hidden)kind='product';
 $('usage').hidden=b.platformUsage!==true;
 if(kind==='usage'&&$('usage').hidden)kind='product';
 $('view-title').textContent=$(kind).textContent;
 $('more').classList.toggle('current',$('other-views').contains($(kind)));
 document.title=$(kind).textContent+' · mily-os';
 preferredView=kind;
 $('environment').dataset.env=b.environment;$('environment').textContent=b.environment;$('environment').hidden=false;
 preferred=b.id+'/'+b.environment;
 for(const button of views)button.setAttribute('aria-pressed',String(button.id===kind));
 if(kind==='developer'){
  ++generation;clear();hosts.hidden=true;
  const panel=$('developer-panel');
  panel.hidden=false;
  stopProduct=developer.mount(panel,originalBusiness,session.sessionRef,api,denied);
  return;
 }
 if(kind==='usage'){
  ++generation;clear();$('usage-panel').hidden=false;
  stopProduct=watchUsage($('usage-panel'),signal=>api('platform/ai-usage','GET',undefined,{},signal),denied);
  return;
 }
 if(kind==='trends'){
  ++generation;clear();$('trend-panel').hidden=false;
  stopProduct=watchTrends($('trend-panel'),b,(range,signal)=>readView(b,'trends/'+range,signal),denied,target);
  return;
 }
 if(kind==='diagnostics'||kind==='insights'||kind==='rollout'){
  ++generation;clear();$('diagnostic-panel').hidden=false;
  stopProduct=watchDiagnostics($('diagnostic-panel'),b,signal=>readView(b,'diagnostics',signal),denied,kind==='insights',kind==='rollout');
  return;
 }
 if(kind==='resources'){
  ++generation;clear();$('resource-panel').hidden=false;
  const base='businesses/'+encodeURIComponent(b.id)+'/'+encodeURIComponent(b.environment)+'/';
  const resources=watchResources($('resource-panel'),b,signal=>api(base+'resources','GET',undefined,{},signal),denied,undefined,target);
  let robot;
  if(b.platformUsage===true){
   const detail=$('resource-robot');
   detail.hidden=false;
   let first=true;
   robot=watchDiagnostics(detail,b,signal=>api(base+'diagnostics','GET',undefined,{},signal),denied,false,false,(root,data)=>{
    renderRobotDetail(root,data,first?target:undefined);
    first=false;
   });
  }
  stopProduct=()=>{resources();robot?.()};
  return;
 }
 if(kind!=='product'){
  const read=()=>snapshot(b,kind==='synthetic'?'monitoring':kind);
  return busy?read():action(read);
 }
 ++generation;clear();$('overview').hidden=false;$('dashboard').hidden=false;
 $('dashboard').dataset.profile=b.baseProfile??'legacy';
 const get=name=>signal=>readView(b,name,signal);
 const product=watchProduct($('overview'),b,get('overview'),denied,get('trends/1h'),updated);
 let metrics,robot;
 if(b.resourceMetrics===true){
  const panel=$('business-metrics');
  $('business-panel').hidden=false;
  panel.hidden=false;
  metrics=watchResources(panel,b,get('resources'),denied,renderBusiness);
  if(b.platformUsage===true){
   $('robot').hidden=false;
   robot=watchDiagnostics($('robot'),b,get('diagnostics'),denied,false,false,renderRobot);
  }
 }
 stopProduct=()=>{product();metrics?.();robot?.()};
}
function selectBusiness(businesses){
 const list=$('list');
 if(!businesses.length&&intake&&!intake.hidden){
  $('businesses').hidden=false;$('businesses').classList.add('intake-only');
  intake.onclick=()=>choose(null,'intake');
  intake.onclick();
  return;
 }
 if(!businesses.length){$('status').textContent='暂无可见产品。请联系维护人登记产品、环境和查看权限，然后刷新。';return}
 for(const b of businesses){
  const label=b.id+'/'+b.environment;
  const held=b.intake;
  const note=held?.hostPaused&&held?.businessPaused?'接收已暂停':
    held?.hostPaused?'主机接收已暂停':held?.businessPaused?'业务接收已暂停':'';
  list.add(new Option(b.id+' / '+b.environment+(b.name===b.id?'':' · '+b.name)+(note?' · '+note:''),label));
 }
 const options=[...list.options];
 const selected=options.find(o=>o.value===preferred)??options.find(o=>o.value==='vite-ai/production')
   ??options.find(o=>o.value.endsWith('/production'))??options[0];
 list.value=selected.value;
 $('businesses').hidden=false;$('picker').hidden=false;
 list.onchange=()=>choose(businesses[list.selectedIndex],preferredView==='rollout'?'rollout':'product');
 $('dashboard').onclick=event=>{
  const link=event.target.closest('button[data-view]');
  if(!link||!views.some(button=>button.id===link.dataset.view&&!button.hidden))return;
  choose(businesses[list.selectedIndex],link.dataset.view,link.dataset.target);
  window.scrollTo(0,0);
 };
 for(const button of views)button.onclick=()=>{
  choose(businesses[list.selectedIndex],button.id);
  if(!button.getClientRects().length)$('more').focus();
  window.scrollTo(0,0);
 };
 choose(businesses[list.selectedIndex],selected.value===preferred&&views.some(v=>v.id===preferredView)?preferredView:'product');
}
async function load(){const g=++generation;hide();session=undefined;if(sessionStorage.getItem(pending)){$('status').textContent='全部设备退出尚未确认，请重试。';$('retry').hidden=false;return}
 try{const s=await api('session'),{businesses}=await api('businesses');
 const beta=shared&&s.buildId?.startsWith('beta-invite-');
 const access=intake&&(!shared||beta)?await api('intake','GET',undefined,{'X-Mily-Session-Ref':s.sessionRef}).catch(error=>{
   if(!businesses.length||error.status===401||error.status===403)throw error;
   return null;
 }):null;
 if(g!==generation)return;
 realm(beta);
 if(intake)intake.hidden=!access?.products?.length;
 session=s;$('change-password').hidden=false;$('account').hidden=false;$('identity').textContent=s.subject;$('avatar').textContent=Array.from(s.subject)[0]?.toUpperCase()??'';$('status').textContent='已连接监控会话';$('logout').hidden=false;$('logout-all').hidden=false;if(!document.hidden)selectBusiness(businesses);
 }catch(e){if(g!==generation)return;hide();$('status').textContent=e.status===401?'请使用内部账号登录':'监控服务暂不可用，请重试。';$('login-form').hidden=e.status!==401}
}
async function snapshot(b,kind='monitoring'){const host=kind==='host',application=kind==='application',g=++generation,start=performance.now();clear();$('monitoring').hidden=false;$('snapshot-status').textContent='正在读取…';
 const expired=()=>{if(g!==generation)return;clear();$('monitoring').hidden=false;$('snapshot-status').textContent='快照已过期，当前状态未知。请重新查看。'};
 try{const r=await readView(b,kind);if(g!==generation)return;
 if(r.scope?.businessId!==b.id||r.scope?.environment!==b.environment||r.dataMode!==(host?'installed_host':application?'installed_application':'synthetic')||(host&&r.summaryScope!=='host-only')||(application&&r.summaryScope!=='configured-application-only'))throw new Error('invalid_snapshot');
 const fresh=r.checks.filter(c=>c.reason==='fresh'),remaining=fresh.length?Math.min(...fresh.map(c=>Math.min(c.observedAt,c.receivedAt)+c.ttlMs-r.evaluatedAt))-(performance.now()-start):null;
 if(remaining!==null&&(!Number.isFinite(remaining)||remaining<=0)){expired();return}
 $('snapshot-status').textContent=application?'仅显示已配置的主服务和任务。':host?'主机资源快照':'合成验证数据，不代表线上业务状态。';
 $('summary').textContent=[b.name,host?'主机资源':application?'服务与任务':'',{healthy:'正常',degraded:'降级',unavailable:'不可用',unknown:'未知'}[r.health]??'未知',
   '有效检查 '+r.coverage.fresh+'/'+r.coverage.applicable,host||application?
   '接入 '+({not_connected:'未接入',enabled:'已登记',revoked:'已撤销',not_adapted:'未适配'}[r.source.state]??'未知'):''].filter(Boolean).join(' · ');
 if(application){
  const source=document.createElement('li');
  source.className='caption';
  source.textContent=[r.source.serviceUnit??'主服务未配置',r.source.taskKey??'任务未配置',
    '重启 '+(fresh.some(c=>c.checkId==='service')?r.source.restarts??'未知':'未知')].join(' · ');
  $('checks').append(source);
 }
 for(const c of r.checks){
   const li=document.createElement('li'),item=document.createElement('details'),title=document.createElement('summary');
   const tag=document.createElement('span'),v=document.createElement('strong'),hint=document.createElement('p');
   tag.className='count '+(c.reason==='fresh'?c.status:'unknown');
   tag.textContent=c.reason==='expired'?'过期':c.reason!=='fresh'?'未知':
     {pass:'通过',fail:'失败',unknown:'未知',not_applicable:'不适用'}[c.status]??'未知';
   v.textContent=host||application?reading(c):'';
   title.append(tag,labels[c.checkId]??c.checkId,v);
   hint.textContent=[c.checkId+' · '+c.reason,c.sourceReason,'有效期 '+c.ttlMs/1000+' 秒',
     '采集 '+(c.observedAt==null?'暂无':new Date(c.observedAt).toLocaleString('zh-CN')),
     '证据 '+(c.evidenceId??'暂无')].filter(Boolean).join(' · ');
   item.append(title,hint);li.append(item);$('checks').append(li);
 }
 if(!r.checks.length)$('checks').textContent='尚未配置检查，当前状态未知。';if(remaining!==null)timer=setTimeout(expired,Math.min(remaining,2147483647));
 }catch(e){if(g!==generation)return;if([401,403,404,409].includes(e.status))return denied();clear();$('monitoring').hidden=false;$('snapshot-status').textContent='读取失败，当前状态未知。'}
}
$('login-form').onsubmit=e=>{e.preventDefault();void action(async()=>{const g=++generation;try{const username=$('username').value.trim(),password=$('password').value;$('password').value='';const bytes=await hashPassword(username,password);if(g!==generation)return;await api('login','POST',{username,passwordHash:Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')});changed();await load()}catch(e){if(g===generation)$('status').textContent=({400:'请核对账号格式。',401:'账号或密码不正确，请确认使用的是本平台账号。',403:'登录来源无效，请重新打开平台首页。',409:'已有会话，请刷新页面后核对当前账号。',429:'登录尝试过多，请一分钟后重试。',503:'登录服务暂不可用，请稍后重试。'})[e.status]??'登录未确认，请检查连接后刷新。'}})};
const dialog=$('password-dialog'),passwordForm=$('password-form');
function closePassword(){
 if(dialog.open)dialog.close();
 passwordForm.reset();
 $('password-error').textContent='';
}
$('change-password').onclick=()=>{
 if(!session||busy)return;
 $('password-user').value=session.subject;
 dialog.showModal();
};
$('password-cancel').onclick=closePassword;
dialog.oncancel=e=>{e.preventDefault();if(!busy)closePassword()};
passwordForm.onsubmit=e=>{
 e.preventDefault();
 if(!dialog.open||!session||busy)return;
 const {subject,sessionRef}=session;
 const current=$('current-password').value,next=$('new-password').value;
 const note=$('password-error');
 if([...next].length<12||!next.trim()){note.textContent='请使用至少 12 个字符的新密码。';return}
 if(current===next){note.textContent='新密码不能与当前密码相同。';return}
 if(next!==$('repeat-password').value){note.textContent='两次输入的新密码不一致。';return}
 void action(async()=>{
  const hex=async value=>Array.from(await hashPassword(subject,value),b=>b.toString(16).padStart(2,'0')).join('');
  note.textContent='正在保存，请稍候…';
  try{
   const passwordHash=await hex(current),newPasswordHash=await hex(next);
   if(!dialog.open||session?.sessionRef!==sessionRef)return;
   const result=await api('password','POST',{passwordHash,newPasswordHash},{'X-Mily-Session-Ref':sessionRef});
   if(result.changed!==true)throw Error('unconfirmed');
  }catch(error){
   if(dialog.open&&session?.sessionRef===sessionRef&&[400,403,429].includes(error.status)){
    $('current-password').value='';$('current-password').focus();
    note.textContent=error.status===429?'尝试过多，请一分钟后再试。':error.status===403?'请核对当前密码。':'请核对新密码。';
    return;
   }
   await load();
   $('status').textContent=error.status===401?'会话已变化，请重新确认账号。':'修改结果未确认，请重新登录核对。';
   return;
  }
  ++generation;hide();session=undefined;
  $('login-form').hidden=false;$('username').value=subject;$('password').value='';
  $('status').textContent='密码已修改，所有设备已退出。请使用新密码重新登录。';
  $('password').focus();changed();
 });
};
$('refresh').onclick=()=>action(load);
$('logout').onclick=()=>action(async()=>{++generation;hide();try{await api('logout','POST');changed();await load()}catch{$('account').hidden=false;$('status').textContent='退出尚未确认，请重试。';$('logout').hidden=false}});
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
