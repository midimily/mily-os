import {hashPassword} from 'p0-password';
const $=id=>document.getElementById(id),pending='mily.alpha.logoutAll';
let generation=0,timer,busy=false,session;
async function api(path,method='GET',body,extra={}){
 const response=await fetch('/monitor/api/'+path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(6000),headers:{'X-Mily-Request':'monitor',...(body?{'Content-Type':'application/json'}:{}),...extra},...(body?{body:JSON.stringify(body)}:{})});
 if(!response.ok){const error=new Error('request_failed');error.status=response.status;throw error}return response.json();
}
function clear(){clearTimeout(timer);$('monitoring').hidden=true;$('summary').textContent='';$('checks').replaceChildren();$('snapshot-status').textContent=''}
function hide(){clear();$('list').replaceChildren();$('businesses').hidden=true;$('identity').textContent='';for(const id of ['login-form','logout','logout-all','retry','leave'])$(id).hidden=true}
function changed(){localStorage.setItem('mily.alpha.session.changed',crypto.randomUUID())}
async function action(fn){if(busy)return;busy=true;document.querySelectorAll('button').forEach(b=>b.disabled=true);try{await fn()}finally{busy=false;document.querySelectorAll('button').forEach(b=>b.disabled=false)}}
async function load(){const g=++generation;hide();session=undefined;if(sessionStorage.getItem(pending)){$('status').textContent='全部设备退出尚未确认，请重试。';$('retry').hidden=false;return}
 try{const s=await api('session'),{businesses}=await api('businesses');if(g!==generation)return;session=s;$('identity').textContent=`当前账号：${s.subject}`;$('status').textContent='已连接监控会话';$('logout').hidden=false;$('logout-all').hidden=false;$('businesses').hidden=false;
 for(const b of businesses){const li=document.createElement('li'),button=document.createElement('button');li.append(document.createTextNode(`${b.name} · ${b.id} / ${b.environment} `));button.textContent='查看监控状态';button.onclick=()=>action(()=>snapshot(b));const host=document.createElement('button');host.textContent='查看主机采集';host.onclick=()=>action(()=>snapshot(b,'host'));const application=document.createElement('button');application.textContent='查看服务与任务';application.onclick=()=>action(()=>snapshot(b,'application'));li.append(button,document.createTextNode(' '),host,document.createTextNode(' '),application);$('list').append(li)}
 if(!businesses.length)$('list').textContent='当前账号没有授权业务。';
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
 if(application){const source=document.createElement('li');source.textContent=`主服务 ${r.source.serviceUnit??'未配置'} · 指定任务 ${r.source.taskKey??'未配置'} · 服务重启计数 ${r.source.restarts??'未知'}`;$('checks').append(source)}
 for(const c of r.checks){const li=document.createElement('li');li.textContent=`${c.checkId}${application?' = '+(c.value===null?'未知':['task-heartbeat','task-success'].includes(c.checkId)?new Date(c.value).toLocaleString('zh-CN'):String(c.value))+' · 来源 '+c.sourceReason:''}${host?' = '+(c.value===null?'未知':c.checkId==='uptime'?c.value+' 秒':(c.value*100).toFixed(1)+'%'):''}：${{pass:'通过',fail:'失败',unknown:'未知',not_applicable:'不适用'}[c.status]??'未知'} · ${c.reason} · TTL ${c.ttlMs/1000} 秒 · 采集 ${c.observedAt===null?'暂无':new Date(c.observedAt).toLocaleString('zh-CN')} · 证据 ${c.evidenceId??'暂无'}`;$('checks').append(li)}
 if(!r.checks.length)$('checks').textContent='尚未配置检查，当前状态未知。';if(remaining!==null)timer=setTimeout(expired,Math.min(remaining,2147483647));
 }catch(e){if(g!==generation)return;clear();$('monitoring').hidden=false;$('snapshot-status').textContent=e.status===401||e.status===404?'会话或业务授权已失效，请刷新。':'读取失败，当前状态未知。'}
}
$('login-form').onsubmit=e=>{e.preventDefault();void action(async()=>{const g=++generation;try{const username=$('username').value,password=$('password').value;$('password').value='';const bytes=await hashPassword(username,password);if(g!==generation)return;await api('login','POST',{username,passwordHash:Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')});changed();await load()}catch(e){if(g===generation)$('status').textContent=e.status===429?'登录尝试过多，请一分钟后重试。':'登录未完成，请核对账号或稍后重试。'}})};
$('refresh').onclick=()=>action(load);
$('logout').onclick=()=>action(async()=>{++generation;hide();try{await api('logout','POST');changed();await load()}catch{$('status').textContent='退出尚未确认，请重试。';$('logout').hidden=false}});
async function all(){const request=JSON.parse(sessionStorage.getItem(pending));if(!request)return;++generation;hide();$('status').textContent='正在确认全部设备退出…';try{const result=await api('logout-all','POST',undefined,{'X-Mily-Logout-ID':request.id,'X-Mily-Session-Ref':request.ref});if(result.status!=='complete'){$('status').textContent='全部设备退出尚未确认；后台继续重试。';$('retry').hidden=false;return}sessionStorage.removeItem(pending);changed();await load()}catch(e){$('status').textContent=e.status===401?'浏览器会话已变更，无法继续查询原退出请求。':'全部设备退出尚未确认，请重试。';$('retry').hidden=e.status===401;$('leave').hidden=e.status!==401}}
$('logout-all').onclick=()=>{if(!session||!confirm('退出当前账号的全部设备？'))return;sessionStorage.setItem(pending,JSON.stringify({id:crypto.randomUUID(),ref:session.sessionRef}));void action(all)};
$('retry').onclick=()=>action(all);
$('leave').onclick=()=>action(async()=>{sessionStorage.removeItem(pending);await load()});
window.addEventListener('storage',e=>{if(e.key==='mily.alpha.session.changed')void load()});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&!busy)void load()});
await action(load);
