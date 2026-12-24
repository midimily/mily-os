import {authBody,changePassword} from './password.mjs';
import {startCycleBridge} from '../platform/cycle-bridge.mjs';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {HostReceiver} from '../collector/receiver.mjs';
import {IdentityStore} from '../identity/store.mjs';
import {MonitoringStore} from '../identity/monitoring-store.mjs';
import {readBusinessMonitoring} from '../identity/monitoring.mjs';
import {productRepository} from './overview.mjs';
import {parseJson} from '../../tools/monitoring-kit/input.mjs';
import {startHistory} from '../platform/history-runtime.mjs';
import {readTrends} from '../platform/trends.mjs';
import {canViewUsage,readUsage} from '../platform/usage.mjs';
import {webPulse,readDiagnostics} from './diagnostics.mjs';
import {AccessError,demand} from '../identity/policy.mjs';
import {sessionCookie,setCookie,browserRequest} from '../browser/policy.mjs';
import {revocationClient} from '../identity/revocation-client.mjs';
import {syncDueRevocations} from '../identity/sync-work.mjs';
import {config,read,lock} from './release.mjs';
// Both the original alpha and the platform build use the same identity, login,
// logout, v1 receiver and session policy. Extensions are selected at build time.
export function startWeb(createServer,openResources,{openHostPool,invitation}={}) {
const planned=Boolean(openHostPool);
process.umask(0o077);
const release=process.argv[2],c=config(read('config.json')),manifest=read(resolve(release,'release.json'));
const usageEnabled=manifest.webBuild?.usageProjection===1;
const agentArchive=planned&&manifest.invitation?.agentSha256&&manifest.invitation.agentSha256===manifest.files['agent.zip']
  ?readFileSync(resolve(release,'agent.zip')):null;
const unlock=lock(process.cwd(),'activity',false),store=new IdentityStore('identity.sqlite'),observations=new MonitoringStore('monitoring.sqlite');
const stored=(...args)=>history.v1(...args);
const receiver=planned?openHostPool(process.cwd(),stored):new HostReceiver('receiver.sqlite',stored);
const history=startHistory(receiver,manifest.platformRelease?.releaseId??'development',{trackPilot:!planned});
const ingestLimits=new Map(),trendLimits=new Map();
function budget(entries,id){
 const now=performance.now();
 let state=entries.get(id);
 if(!state){state={start:now,attempts:0,busy:0};entries.set(id,state);}
 if(now-state.start>=60000){state.start=now;state.attempts=0;}
 return state;
}
function repositoriesFor(receiver){
const repositories={monitoring:observations,host:receiver,application:{read:(scope,now)=>receiver.readApplication(scope,now)},overview:productRepository(receiver,planned)};
if(planned) {
 // Apply the same installation and expiry rules to direct detail requests as to the overview.
 for(const kind of ['host','application']){
  const original=repositories[kind];
  repositories[kind]={read(scope,now){
   const view=original.read(scope,now);
   demand(view.source.state!=='not_connected'&&(kind!=='application'||view.source.healthProfile),404,'feature_unavailable');
   for(const row of view.checks)if(row.reason!=='fresh'){
    row.value=null;
    if(row.checkId==='service')view.source.restarts=null;
   }
   return view;
  }};
 }
}
return repositories;
}
const key=readFileSync('alpha-key.txt','utf8').trim(),controller=new AbortController();
const send=revocationClient(`http://127.0.0.1:${c.kernelPort}`,readFileSync('revocation-key.txt','utf8').trim());
const sync=(async()=>{while(!controller.signal.aborted){try{await syncDueRevocations(store,send,controller.signal)}catch{}try{await delay(1000,undefined,{signal:controller.signal})}catch{}}})();
let loginBusy=false,attempts=0,windowStart=Date.now();
const assets=new Map(['index.html','app.js','style.css'].map(n=>[n,readFileSync(resolve(release,n))]));
async function identity(path,body){
 try{const text=JSON.stringify(body),r=await fetch(`http://127.0.0.1:${c.kernelPort}${path}`,{method:'POST',headers:{authorization:`Bearer ${key}`,'content-type':'application/json','content-length':String(Buffer.byteLength(text))},body:text,redirect:'error',signal:AbortSignal.timeout(3000)});
  if(!r.ok){await r.body?.cancel();throw new AccessError(r.status===401?401:503,'login_unavailable')}
  let data='';for await(const b of r.body){data+=Buffer.from(b).toString();demand(data.length<=4096,503,'identity_unavailable')}return JSON.parse(data);
 }catch(e){if(e instanceof AccessError)throw e;throw new AccessError(503,'identity_unavailable')}
}
const resources=openResources?.({identity:store,origin:c.origin,history,...(planned?{hostPool:receiver}:{})});
const pulse=webPulse(),rejections=new Map();
if(manifest.webBuild?.scheduledAnalysis===1){
  const stopCycle=startCycleBridge({receiver,resources,pulse});
  controller.signal.addEventListener('abort',stopCycle,{once:true});
}
const handle=async(req,res)=>{
 res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Frame-Options','DENY');
 try{
  demand(req.headers.host===new URL(c.origin).host,421,'invalid_host');
  const url=new URL(req.url,c.origin);demand(req.url===url.pathname&&!url.search,400,'invalid_request');
  const file={'/':'index.html','/app.js':'app.js','/style.css':'style.css'}[url.pathname];
  if(file&&req.method==='GET'){
   res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
   res.writeHead(200,{'Content-Type':file.endsWith('.html')?'text/html; charset=utf-8':file.endsWith('.js')?'text/javascript; charset=utf-8':'text/css; charset=utf-8'});res.end(assets.get(file));return;
  }
  if(req.method==='POST'&&['/collector/v1/host','/collector/v1/application'].includes(url.pathname)){
   demand(req.headersDistinct.authorization?.length===1,401,'installation_invalid');
   demand(!req.headers.origin&&!req.headers.cookie&&!req.headers['sec-fetch-site']&&!req.headers['transfer-encoding']&&!req.headers['content-encoding'],403,'collector_request_refused');
   demand(req.headers['content-type']==='application/json'&&/^\d{1,4}$/.test(req.headers['content-length']??'')&&Number(req.headers['content-length'])>0&&Number(req.headers['content-length'])<=4096,400,'invalid_collector_request');
   const credential=/^Bearer (mi_[A-Za-z0-9_-]{43})$/.exec(req.headers.authorization??'')?.[1];
   const installation=receiver.authenticate(credential);
   try {
   const quota=budget(ingestLimits,planned?installation:'legacy');
   demand(quota.busy<2&&++quota.attempts<=120,429,'receiver_rate_limited');quota.busy++;
   try{let bytes=0,chunks=[];for await(const b of req){bytes+=b.length;demand(bytes<=4096,400,'sample_too_large');chunks.push(b)}let sample;try{sample=parseJson(Buffer.concat(chunks))}catch{throw new AccessError(400,'invalid_host_sample')}
    const receipt=url.pathname.endsWith('/application')?receiver.acceptApplication(credential,sample):receiver.accept(credential,sample);res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(receipt));return;
   }finally{quota.busy--}
   } catch(error) {
    // Bounded by provisioned installations x two channels. Never attribute unauthenticated traffic.
    rejections.set(installation+'/'+url.pathname.split('/').at(-1),
      {at:Date.now(),status:error instanceof AccessError?error.status:503});
    throw error;
   }
  }
  const login=req.method==='POST'&&url.pathname==='/monitor/api/login';
  const change=req.method==='POST'&&url.pathname==='/monitor/api/password';
  browserRequest((login||change)?{method:req.method,headers:{...req.headers,'content-length':'0'}}:req,c.origin);
  demand(!req.headers.authorization&&!req.headers['transfer-encoding'],400,'invalid_request');
  const token=sessionCookie(req.headers);let result;
  if(login||change){
   demand(!req.headers['content-encoding'],400,'invalid_request');
   if(change)demand(token,401,'session_required');
   if(login&&token)try{store.describeSession(token);throw new AccessError(409,'session_exists')}catch(e){if(e.status!==401)throw e}
   demand(req.headers['content-type']==='application/json'&&/^\d{1,3}$/.test(req.headers['content-length']??'')&&Number(req.headers['content-length'])<=512,400,'invalid_request');
   if(Date.now()-windowStart>=60000){windowStart=Date.now();attempts=0}demand(!loginBusy&&++attempts<=8,429,'login_rate_limited');loginBusy=true;
   try{
    let bytes=0,chunks=[];for await(const b of req){bytes+=b.length;demand(bytes<=512,400,'invalid_request');chunks.push(b)}
    const data=authBody(Buffer.concat(chunks),change);
    if(login&&invitation?.accepts(data.username)){
      await invitation.login(req,res,data);
      return;
    }
    if(change){
     result=await changePassword(store,identity,token,req.headers['x-mily-session-ref'],data,
       ()=>res.setHeader('Set-Cookie',setCookie('',0)));
    }else{
    const fence=store.authorizationFence(),{credential}=await identity('/login',data),{subject}=await identity('/verify',{credential});
    const session=store.redeem(store.issue(subject,credential,fence));
    res.setHeader('Set-Cookie',setCookie(session.token,session.expiresAt-Math.floor(Date.now()/1000)));result={authenticated:true};
    }
   }finally{loginBusy=false}
  }else{
   for await(const b of req)demand(b.length===0,400,'body_not_allowed');
   demand(token||(req.method==='POST'&&url.pathname==='/monitor/api/logout'),401,'session_required');
   if(req.method==='GET'&&url.pathname==='/monitor/api/session')result={...store.describeSession(token),buildId:manifest.buildId,features:manifest.features};
   else if(agentArchive&&req.method==='GET'&&url.pathname==='/monitor/api/agent.zip'){
    store.describeSession(token);
    res.writeHead(200,{'Content-Type':'application/zip','Content-Disposition':'attachment; filename="mily-os-agent.zip"'});
    res.end(agentArchive);return;
   }
   else if(req.method==='GET'&&url.pathname==='/monitor/api/businesses'){
    const businesses=store.readBusinesses(token);
    result={businesses:resources?resources.decorate(token,businesses):businesses};
    if(planned)result.businesses=result.businesses.map(b=>{
      const installations=receiver.list({businessId:b.id,environment:b.environment});
      return {...b,installations,baseProfile:installations.length===1?installations[0].baseProfile:installations.length?'multiple':'none'};
    });
    if(usageEnabled){
      const {subject}=store.describeSession(token);
      result.businesses=result.businesses.map(b=>canViewUsage(subject,b)?{...b,platformUsage:true}:b);
    }
   }
   else if(usageEnabled&&req.method==='GET'&&url.pathname==='/monitor/api/platform/ai-usage')
    result=readUsage(store,token);
   else if(req.method==='POST'&&url.pathname==='/monitor/api/logout'){if(token)try{store.logout(token)}catch(e){if(e.status!==401)throw e}res.setHeader('Set-Cookie',setCookie('',0));result={revoked:true}}
   else if(['GET','POST'].includes(req.method)&&url.pathname==='/monitor/api/logout-all')result=req.method==='POST'?store.logoutAll(token,req.headers['x-mily-logout-id'],req.headers['x-mily-session-ref']):store.logoutAllStatus(token,req.headers['x-mily-logout-id']);
   else if(req.method==='GET'&&/^\/monitor\/api\/businesses\/[A-Za-z0-9][A-Za-z0-9_.@-]{0,127}\/[A-Za-z0-9][A-Za-z0-9_.@-]{0,127}\/(?:installations\/[a-z][a-z0-9_-]{0,63}\/)?(?:monitoring|host|application|overview|diagnostics|trends\/(?:1h|24h|7d))$/.test(url.pathname)){
    const p=url.pathname.split('/'),scope={businessId:p[4],environment:p[5]};
    const installationId=p[6]==='installations'?p[7]:undefined;
    const [kind,window]=p.slice(installationId?8:6);
    demand(planned?kind!=='monitoring':!installationId,404,'feature_unavailable');
    // Refuse an ungranted scope before probing its host directory or consuming its budget.
    if(planned)store.readBusinesses(token,scope);
    const selected=planned?receiver.select(scope,installationId):receiver;
    if(kind==='trends') {
      store.describeSession(token);
      const quota=budget(trendLimits,planned?scope.businessId+'/'+scope.environment:'legacy');
      demand(++quota.attempts<=60,429,'trend_rate_limited');
      result=readTrends({store,receiver:selected,resources,history:history.store,planned},token,scope,window);
    } else result=kind==='diagnostics'?readDiagnostics({store,receiver:selected,pulse,resources,rejections,planned},token,scope)
      :await readBusinessMonitoring(store,repositoriesFor(selected)[kind],token,scope);
    if(installationId)result.installationId=installationId;
   }else throw new AccessError(404,'feature_unavailable');
  }
  res.writeHead(result?.status==='pending'?202:200,{'Content-Type':'application/json'});res.end(JSON.stringify(result));
 }catch(e){res.writeHead(e instanceof AccessError?e.status:503,{'Content-Type':'application/json',Connection:'close'});res.end(JSON.stringify({error:e instanceof AccessError?e.code:'monitor_unavailable'}))}
};
const route=resources?(req,res)=>resources.handle(req,res,handle):handle;
const server=createServer({key:readFileSync('tls-key.pem'),cert:readFileSync('tls-cert.pem'),minVersion:'TLSv1.2',maxHeaderSize:8192,requestTimeout:5000,headersTimeout:5000},
 invitation?invitation.wrap(route):route);
server.on('upgrade',(_,socket)=>socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'));
server.maxRequestsPerSocket=100;
server.listen(c.port,c.listenHost,()=>{if(process.connected)process.send({event:'listen',port:c.port})});
let stopping=false;function stop(){if(stopping)return;stopping=true;controller.abort();server.close(async()=>{await sync;pulse.close();history.close();resources?.close();observations.close();receiver.close();store.close();unlock();if(process.connected)process.disconnect()});server.closeAllConnections()}
for(const signal of ['SIGTERM','SIGINT','disconnect'])process.on(signal,stop);
}
