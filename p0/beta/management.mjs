import {AccessError,demand} from '../identity/policy.mjs';
import {exact} from '../collector/application-protocol.mjs';
import {digest} from '../platform/activation.mjs';
import {hostStatus,withHost} from '../collector/host-pool.mjs';
import {browserToken,readBody} from './developer.mjs';
import {revokeMetrics} from './direct.mjs';
import {invitation} from './inspection.mjs';
import {applyIntake,recordAction} from './intake.mjs';
import {releaseInvitation,withdraw} from './invite.mjs';

const route=/^\/monitor\/api\/intake(?:\/([a-z][a-z0-9_-]{0,63})\/(test|staging)\/(invite|withdraw|renew|cancel-renewal|revoke-host|revoke-direct|pause|resume))?$/;
const actions=['prepare-renewal','renew','cancel-renewal','grant','revoke','prepare','invite','withdraw','host','revoke-host','revoke-direct','pause','resume',
  'publisher-submit','publisher-pause','publisher-resume','approve','reject'];
function history(db,scope){
  const names=['test.product.enroll',...actions.map(a=>'test.intake.'+a)];
  return db.prepare(`SELECT at,actor,action,target FROM audit WHERE scopes_json=?
    AND action IN (`+names.map(()=>'?').join(',')+') ORDER BY sequence DESC LIMIT 50')
    .all(JSON.stringify([scope]),...names).map(row=>{
      if(row.action==='test.product.enroll')return {at:row.at*1000,actor:row.actor,action:'enroll',subject:row.target};
      const {hash,subject,kind,reason,epoch,id,generation,rotate}=JSON.parse(row.target);
      return {at:row.at*1000,actor:row.actor,action:row.action.slice('test.intake.'.length),hash,subject,kind,reason,epoch,id,generation,rotate};
    });
}

// The identity lock protects the last session and role check, the epoch and
// the audit record. No body reads, network calls or awaits under this lock.
function permissions(db,token,{subject,sessionRef}){
  demand(db.prepare(`SELECT 1 FROM sessions s JOIN users u USING(subject)
    WHERE s.digest=? AND s.subject=? AND s.session_id=? AND s.revoked=0 AND s.expires>?
    AND s.epoch=u.epoch AND u.enabled=1 AND s.upstream_digest IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM credential_ends WHERE digest=s.upstream_digest)`)
    .get(digest(token),subject,sessionRef,Math.floor(Date.now()/1000)),401,'session_changed');
  if(db.prepare('SELECT sync_pending FROM users WHERE subject=?').get(subject).sync_pending)return [];
  if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='beta_managers'").get())return [];
  return db.prepare(`SELECT b.id businessId,b.environment,b.name,m.generation,g.subject AS reader
    FROM businesses b JOIN beta_intake i ON i.product=b.id AND i.environment=b.environment
    LEFT JOIN beta_managers m ON m.product=b.id AND m.environment=b.environment AND m.subject=?
    LEFT JOIN grants g ON g.business_id=b.id AND g.environment=b.environment AND g.subject=?
    WHERE b.environment IN ('test','staging') AND (m.subject IS NOT NULL OR g.subject IS NOT NULL)
    ORDER BY b.id,b.environment`).all(subject,subject);
}

export function management({identity,origin,intake},instance,key,findReview,renew){
  function describe(row,subject,db){
    const {businessId,environment,name,generation,reader}=row;
    const scope={businessId,environment},state=intake.read(scope);
    const review=reader&&findReview(scope,subject,state);
    if(reader&&!review)return null;
    let invite;
    try{invite=invitation(instance,scope,key);}catch{invite={state:'unknown'};}
    if(review&&invite.state!=='invited')return null;
    const base={...scope,name,...state,invitation:invite,audit:history(db,scope)};
    if(review)return {...base,role:'reviewer',review};
    const hosts=hostStatus(instance,scope);
    const {lastStoredAt,...fixed}=invite;
    const guard=digest(JSON.stringify([scope,subject,generation,state.epoch,fixed,hosts.map(h=>[h.id,h.enabled])]));
    return {...base,role:'manager',hosts,guard};
  }
  function change(db,row,subject,action,body){
    const fields=action==='pause'||action==='resume'?['kind','reason']:action==='revoke-host'||action==='revoke-direct'?['id']:[];
    demand(exact(body,['guard',...fields]),400,'invalid_action');
    demand(body.guard===row.guard,409,'stale_view');
    const {businessId,environment,invitation:invite}=row,scope={businessId,environment};
    if(action==='pause'||action==='resume'){
      applyIntake(db,scope,row,action,body.kind,row.epoch,body.reason,subject);
    }else if(action==='invite'){
      demand(invite.state==='prepared'&&!row.businessPaused,409,'invitation_unavailable');
      recordAction(db,scope,subject,action,{hash:invite.manifestSha256});
      releaseInvitation(instance,scope,key,db);
    }else if(action==='renew'||action==='cancel-renewal'){
      demand(invite.state==='invited'&&invite.renewal,409,'no_pending_renewal');
      const {id,generation,rotate}=invite.renewal;
      recordAction(db,scope,subject,action,{generation,rotate});
      renew(scope,{control:db,id,apply:action==='renew',actor:subject});
    }else if(action==='withdraw'){
      demand(['prepared','invited'].includes(invite.state),409,'invitation_unavailable');
      recordAction(db,scope,subject,action,{hash:invite.manifestSha256});
      withdraw(instance,businessId,environment,key,invite.state==='prepared');
    }else if(action==='revoke-direct'){
      demand(invite.state==='direct_installation'&&body.id===invite.installationId&&
        (invite.collector||invite.reader),409,'installation_changed');
      recordAction(db,scope,subject,action,{id:body.id});
      revokeMetrics(instance,businessId,body.id,key,environment);
    }else{
      demand(action==='revoke-host'&&row.hosts.some(h=>h.id===body.id&&h.enabled),404,'installation_not_found');
      recordAction(db,scope,subject,action,{id:body.id});
      withHost(instance,body.id,receiver=>{
        demand(receiver.activeId(scope)===body.id,409,'installation_changed');
        receiver.revoke(body.id);
      });
    }
    return {updated:true};
  }
  return async function handle(req,res){
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Type','application/json');
    try{
      const match=route.exec(req.url);
      demand(match,404,'not_found');
      const [,product,env,action]=match;
      const token=browserToken(req,origin,!!action);
      const session=identity.describeSession(token);
      demand(req.headers['x-mily-session-ref']===session.sessionRef,403,'session_changed');
      const body=action?await readBody(req):null;
      const result=intake.transaction(db=>{
        const roles=permissions(db,token,session);
        if(!action)return {products:roles.map(r=>describe(r,session.subject,db)).filter(Boolean)};
        const role=roles.find(r=>!r.reader&&r.generation&&r.businessId===product&&r.environment===env);
        demand(role,404,'scope_not_found');
        return change(db,describe(role,session.subject,db),session.subject,action,body);
      });
      res.end(JSON.stringify(result));
    }catch(error){
      res.writeHead(error instanceof AccessError?error.status:503,{Connection:'close'});
      res.end(JSON.stringify({error:error instanceof AccessError?error.code:'management_unavailable'}));
    }
  };
}
