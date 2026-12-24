// The E033-E rehearsal is restricted to loopback. The platform build supplies
// only a verified, time-limited activation selected by the local operator.
import {digest} from './activation.mjs';
import {checkPilot,checkBot} from './production.mjs';
import {browserRequest,sessionCookie} from '../browser/policy.mjs';
import {AccessError,demand} from '../identity/policy.mjs';
import {BATCH_BYTES} from '../../tools/monitoring-kit/batch.mjs';
import {parseJson} from '../../tools/monitoring-kit/input.mjs';
import {monitoringConsole} from './console.mjs';

const errors=new Map([
  [401,['unauthorized']],
  [403,['role_denied','scope_denied','resource_denied','grant_revoked']],
  [409,['batch_conflict','sample_conflict','sequence_too_old','overlapping_window','plan_mismatch','no_active_plan']],
  [413,['batch_too_large']],
  [429,['stream_capacity','series_capacity','write_limit']],
  [400,['invalid_json','duplicate_key','too_deep','invalid_batch','invalid_event','duplicate_series',
    'event_binding_mismatch','invalid_task_backlog','invalid_task_clock','invalid_task_fields','unapproved_success',
    'invalid_bot_window','invalid_ratio_counts','invalid_ratio_fields','invalid_ratio_window','ratio_overflow',
    'dimension_mismatch','invalid_observed_at','ratio_binding_mismatch','task_binding_mismatch']]
].flatMap(([status,items])=>items.map(reason=>[reason,status])));

function safeError(error) {
  if(error instanceof AccessError) return error;
  const status=errors.get(error?.message);
  return status?new AccessError(status,error.message):new AccessError(503,'monitor_unavailable');
}

function quota(max,clock) {
  let start=clock(),count=0;
  return ()=>{
    const now=clock();
    if(now-start>=60000){start=now;count=0;}
    demand(++count<=max,429,'pilot_rate_limited');
  };
}

export function resourceRoutes({registry,identity,bindings,scope,origin,activation,history,intake,bot=false,clock=()=>performance.now()}) {
  const site=new URL(origin);
  const target=Object.freeze(structuredClone(scope));
  const valid=id=>typeof id==='string'&&/^[a-z][a-z0-9_-]{0,63}$/.test(id);
  const approval=activation?.approval;
  const production=target.environment==='production'&&Boolean(approval);
  if(production)(bot?checkBot:checkPilot)(approval);
  const staging=target.environment==='staging'&&site.hostname==='localhost'&&approval?.audience==='mily-os/resource-staging/v1';
  if(site.protocol!=='https:'||site.origin!==origin||(!production&&target.environment!=='test'&&!staging)||
    (approval&&['businessId','environment','installationId'].some(k=>approval[k]!==target[k]))||
    !valid(target.businessId)||!valid(target.installationId)||!Array.isArray(bindings)||
    !bindings.length||bindings.some(b=>b.businessId!==target.businessId||
      b.environment!==target.environment||b.installationId!==target.installationId))
    throw Error('invalid_pilot_binding');
  const ui=monitoringConsole({registry,identity,bindings,approval});
  const current=()=>demand(!activation||activation.current(),403,'activation_inactive');
  const business={businessId:target.businessId,environment:target.environment};
  function plan(key) {
    current();
    demand(!intake?.read(business).businessPaused,403,'operator_paused');
    demand(!activation?.accepting||activation.accepting(),403,'collection_paused');
    if(approval)demand(digest(key)===approval.collectorDigest,401,'unauthorized');
    return registry.collectorPlan(key,target,approval);
  }
  const ingest=quota(60,clock),reads=quota(60,clock);
  const path='/monitor/api/businesses/'+target.businessId+'/'+target.environment+'/resources';
  let busy=false,lastRejection=null;
  async function receive(req) {
    const h=req.headers,d=req.headersDistinct;
    demand(!['origin','cookie','sec-fetch-site','transfer-encoding','content-encoding','expect']
      .some(k=>Object.hasOwn(d,k)),403,'collector_request_refused');
    const key=/^Bearer ([a-f0-9]{64})$/.exec(h.authorization??'')?.[1];
    demand(key&&d.authorization?.length===1,401,'unauthorized');
    if(req.url==='/v2/plans/active') {
      demand(req.method==='GET'&&(!d['content-length']||h['content-length']==='0'),400,'invalid_request');
      ingest();
      return plan(key);
    }
    demand(req.method==='POST'&&d['content-type']?.length===1&&h['content-type']==='application/json'&&
      d['content-length']?.length===1&&/^[1-9][0-9]{0,6}$/.test(h['content-length']),400,'invalid_request');
    const length=Number(h['content-length']);
    demand(length<=BATCH_BYTES,413,'batch_too_large');
    ingest();
    demand(!busy,429,'pilot_rate_limited');
    plan(key);
    busy=true;
    try {
      const chunks=[];
      let bytes=0;
      for await(const chunk of req) {
        bytes+=chunk.length;
        demand(bytes<=length,400,'invalid_request');
        chunks.push(chunk);
      }
      demand(bytes===length,400,'invalid_request');
      const body=parseJson(Buffer.concat(chunks));
      // accept verifies the same token again, including grant expiry, resource
      // restrictions, the active revision and remaining points, in one transaction.
      const commit=()=>{
        current();
        demand(!activation?.accepting||activation.accepting(),403,'collection_paused');
        return registry.accept(key,body,Date.now(),approval,history?(...args)=>history.v2(target,...args):undefined);
      };
      return intake?intake.write(business,'business',commit):commit();
    } catch(error) {
      // Only this activation's verified collector can reach the body parser.
      lastRejection={at:Date.now(),status:safeError(error).status};
      throw error;
    } finally {busy=false;}
  }

  async function handle(req,res,next) {
    const display=req.url===path;
    if(!display&&req.url!=='/collector/v2/batches'&&req.url!=='/v2/plans/active') return next(req,res);
    res.setHeader('cache-control','no-store');
    res.setHeader('x-content-type-options','nosniff');
    res.setHeader('referrer-policy','no-referrer');
    try {
      demand(req.socket.encrypted===true&&(approval?req.socket.servername===site.hostname:
        req.socket.remoteAddress==='127.0.0.1'),403,'pilot_local_only');
      demand(req.headersDistinct.host?.length===1&&req.headers.host===site.host,421,'invalid_host');
      if(display) {
        demand(req.method==='GET'&&!req.headersDistinct.authorization&&
          !req.headersDistinct['content-encoding']&&(req.headersDistinct.cookie?.length??0)<=1,403,'session_required');
        browserRequest(req,origin);
        const token=sessionCookie(req.headers);
        demand(token,401,'session_required');
        reads();
        if(approval) {
          current();
          const snapshot=ui.snapshot(token,business);
          const expires=Math.min(snapshot.authorizationExpiresAt,identity.describeSession(token).expiresAt*1000);
          current();
          demand(expires>Date.now(),403,'activation_inactive');
          res.writeHead(200,{'Content-Type':'application/json'});
          res.end(JSON.stringify({...snapshot,authorizationExpiresAt:expires}));
          return;
        }
        const html=ui.view(token,business);
        res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','X-Frame-Options':'DENY',
          'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"});
        res.end(html);
      } else {
        const result=await receive(req);
        res.writeHead(200,{'Content-Type':'application/json'});
        res.end(JSON.stringify(result));
      }
    } catch (error) {
      // Losing a server-side reader must not sign a user out of the v1 UI.
      const {status,code}=display&&approval&&!(error instanceof AccessError)&&error?.message==='unauthorized'?
        new AccessError(403,'resource_access_denied'):safeError(error);
      res.writeHead(status,{'Content-Type':'application/json',Connection:'close',
        ...(status===429?{'Retry-After':'60'}:{})});
      res.end(JSON.stringify({error:code}));
    }
  }
  function decorate(token,businesses) {
    if(!approval||!activation.current())return businesses;
    return businesses.map(b=>{
      if(b.id!==business.businessId||b.environment!==business.environment)return b;
      try {
        if(ui.available(token,business)&&activation.current())return {...b,resourceMetrics:true};
      } catch { /* keep v1 available if a v2 reader has been revoked */ }
      return b;
    });
  }
  function diagnostics(token,scope,now) {
    if(!approval||scope.businessId!==business.businessId||scope.environment!==business.environment)return null;
    try {
      current();
      const report=ui.diagnostics(token,business,now);
      current();
      if(report.authorizationExpiresAt<=Date.now())return null;
      if(report.utcPoints)report.lastRejection=lastRejection;
      return report;
    } catch {return null;}
  }
  function historyAccess(token,scope,now) {
    const data=diagnostics(token,scope,now);
    if(!data?.planRevision)return null;
    return {installationId:target.installationId,planRevision:data.planRevision,
      authorizationExpiresAt:data.authorizationExpiresAt,
      series:data.series.filter(s=>s.state!=='revoked').map(({definitionId,dimensions,resourceKey,template,name})=>
        ({definitionId,dimensions,resourceKey,template,name}))};
  }
  // No session or API route can request a model call. The separate local
  // service consumes only the code projection when explicitly enabled.
  function queueEvidence(now) {
    if(!production)return null;
    current();
    const reader=activation.bindings[0].reader;
    const report=registry.diagnostics(reader,now,approval);
    if(report.registration!=='enabled'||report.authorizationExpiresAt<=now||
       report.planRevision!==approval.planRevision||report.series.length!==1)return null;
    const point=registry.dashboard(reader,now,approval).checks[0];
    current();
    if(point?.definitionId!==(bot?'bot_delivery':'wechat_execution'))return null;
    if(bot){
      if(!(point.observedAt>=approval.issuedAt&&point.receivedAt>=approval.issuedAt)){
        return {point:{quality:'missing',value:null},plan:approval.planRevision,until:report.authorizationExpiresAt};
      }
      return {point,plan:approval.planRevision,until:report.authorizationExpiresAt};
    }
    return {point,plan:approval.planRevision,issuedAt:approval.issuedAt,
      expiresAt:report.authorizationExpiresAt,remaining:report.utcPoints.remaining};
  }
  return {handle,decorate,diagnostics,historyAccess,...(production?{queueEvidence}:{})};
}
