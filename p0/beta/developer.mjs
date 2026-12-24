import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {browserRequest,sessionCookie} from '../browser/policy.mjs';
import {AccessError,demand} from '../identity/policy.mjs';
import {PlatformRegistry} from '../platform/registry.mjs';
import {resourceRoutes} from '../platform/edge.mjs';
import {digest} from '../platform/activation.mjs';
import {parseJson} from '../../tools/monitoring-kit/input.mjs';
import {readInvitation,checkInvitationStore} from './invite.mjs';
import {decideRenewal} from './renewal.mjs';
import {recordAction} from './intake.mjs';
import {workflow} from './workflow.mjs';
import {packages} from './packages.mjs';

export const developerRoute=/^\/monitor\/api\/businesses\/([a-z][a-z0-9_-]{0,63})\/(test|staging)\/developer(?:\/(preview|submit|approve|reject|pause|resume|access|files\/[a-zA-Z0-9_.-]{1,96}))?$/;
export function browserToken(req,origin,post){
  const h=req.headers;
  demand(req.socket.encrypted&&h.host===new URL(origin).host&&req.headersDistinct.host?.length===1&&
    (req.headersDistinct.cookie?.length??0)<=1&&!h.authorization&&!h['transfer-encoding']&&!h['content-encoding']&&
    req.method===(post?'POST':'GET'),403,'invalid_request');
  browserRequest(post?{method:'POST',headers:{...h,'content-length':'0'}}:req,origin);
  const token=sessionCookie(h);
  demand(token,401,'session_required');
  return token;
}

export async function readBody(req){
  const h=req.headers;
  demand(h['content-type']==='application/json'&&/^[1-9]\d{0,4}$/.test(h['content-length'])&&
    Number(h['content-length'])<=12288,400,'invalid_request');
  const chunks=[];
  let length=0;
  for await(const part of req){
    length+=part.length;
    demand(length<=12288,413,'body_too_large');
    chunks.push(part);
  }
  demand(length===Number(h['content-length']),400,'invalid_body');
  try{return parseJson(Buffer.concat(chunks));}catch{throw new AccessError(400,'invalid_body');}
}

export function openInvitation(options,key,folder,businessId,environment){
  const {identity,origin,intake}=options;
  const invite=readInvitation(folder,key,businessId,environment);
  const {payload,manifest,current,database,term}=invite;
  demand(current(),403,'invitation_inactive');
  const {spec,reader}=payload;
  const business={businessId,environment},scope={...business,installationId:spec.installationId};
  const db=new DatabaseSync(database);
  let registry;
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=250');
    checkInvitationStore(db,payload,term);
    registry=new PlatformRegistry(database);
    const flow=workflow({db,registry,payload,manifest,current,term});
    const activation={current,approval:flow.approval,accepting:flow.accepting};
    const bindings=[spec.subject,spec.reviewer].map(subject=>({...scope,reader,subject,resources:flow.approval.resources}));
    const routes=resourceRoutes({...options,scope,registry,activation,bindings});
    function access(token){
      const fence=identity.beginBusinessMonitoringRead(token,business);
      const role=fence.subject===spec.subject?'publisher':fence.subject===spec.reviewer?'reviewer':null;
      demand(role&&current(),404,'invitation_unavailable');
      const finish=()=>{
        identity.finishBusinessMonitoringRead(token,fence);
        demand(current(),404,'invitation_unavailable');
      };
      return {role,finish,ref:fence.sessionRef};
    }
    let start=0,count=0;
    const inventory=file=>packages(join(folder,'packages'),payload.hashes,file);
    async function developer(req,res,action){
      const post=action&&action!=='access'&&!action.startsWith('files/');
      res.setHeader('Cache-Control','private, no-store');
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('Referrer-Policy','no-referrer');
      res.setHeader('Content-Type','application/json');
      try{
        const h=req.headers;
        const token=browserToken(req,origin,post);
        const {role,finish,ref}=access(token);
        const now=Date.now();
        if(now-start>60000){start=now;count=0;}
        demand(++count<=120,429,'too_many_requests');
        let result;
        if(post){
          demand(h['x-mily-session-ref']===ref,403,'session_changed');
          const body=await readBody(req);
          finish();
          result=intake.serialized(business,(state,control)=>{
            if(action!=='preview')recordAction(control,business,role==='reviewer'?spec.reviewer:spec.subject,
              role==='publisher'?'publisher-'+action:action,body?.hash?{hash:body.hash}:{});
            return flow.act(role,action,body,state);
          });
        }else if(action==='access'){
          demand(h['x-mily-session-ref']===ref,403,'session_changed');
          result={authorized:true,generation:term.generation,intakeEpoch:intake.read(business).epoch};
        }else if(action){
          const file=action.slice(6);
          const {data}=inventory(file);
          finish();
          res.setHeader('Content-Type','application/octet-stream');
          res.setHeader('Content-Disposition','attachment; filename="'+file+'"');
          return res.end(data);
        }else{
          result=flow.view(role,intake.read(business));
          result.hosts=(options.hostPool?.list(business)??[]).map(({id,enabled})=>{
            const report=enabled?options.hostPool.select(business,id).arrivals(business)?.host:null;
            return {id,enabled,lastStoredAt:report?.lastStoredAt??null};
          });
          result.validUntil=Math.min(result.expiresAt,identity.describeSession(token).expiresAt*1000);
          try{result.kit=inventory().info;}catch{result.kit=null;}
        }
        finish();
        res.end(JSON.stringify(result));
      }catch(error){
        res.writeHead(error instanceof AccessError?error.status:503,{Connection:'close'});
        res.end(JSON.stringify({error:error instanceof AccessError?error.code:'invitation_unavailable'}));
      }
    }
    return {scope,collectorDigest:term.collectorDigest,readerDigest:digest(reader),planRevision:digest(payload.publisher),
      routes:{...routes,developer,
        get collectorDigest(){return term.collectorDigest;},
        renew(options){
          checkInvitationStore(db,payload,term);
          return decideRenewal({db,key,invite,...options});
        },
        review(subject,state){
        if(subject!==spec.reviewer||!current())return null;
        return flow.review(state);
      },decorate(token,list){
        const result=routes.decorate(token,list);
        try{access(token).finish();return result.map(b=>({...b,developer:true}));}catch{return result;}
      },close(){registry.close();db.close();}}};
  }catch(error){registry?.close();db.close();throw error;}
}
