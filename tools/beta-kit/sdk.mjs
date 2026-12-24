// Offline wire helpers. Never read credentials, create an identity or send requests here.
import {createHash} from 'node:crypto';
import {validateSample as validateHost} from '../../p0/collector/protocol.mjs';
import {exact} from '../../p0/collector/application-protocol.mjs';
import {validateBatch,matchBatchReceipt} from '../monitoring-kit/batch.mjs';
import {matchReceipt,validateProposal} from '../monitoring-kit/exchange.mjs';
import {review,compare} from '../monitoring-kit/review.mjs';
import schema from '../monitoring-kit/schema/manifest.v1.json' with {type:'json'};

export {createProposal} from '../monitoring-kit/exchange.mjs';
export {validateSample,validateManifest} from '../monitoring-kit/contract.mjs';
export {review,validateHost,validateBatch,matchBatchReceipt};

export const version='0.5.0-beta.1';
export const receiver='beta-multi-v1';
export const environments=['test','staging'];
export const id=s=>typeof s==='string'&&new RegExp(schema.$defs.identifier.pattern,'u').test(s);
export const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
export function requireThat(ok,reason){if(!ok)throw Error(reason);}
export function scope(project,environment){
  requireThat(id(project)&&environments.includes(environment),'invalid_scope');
  return {project_key:project,environment};
}

export function packet(kind,value,manifest,revision){
  requireThat(['host','business'].includes(kind),'invalid_mode');
  const batch=structuredClone(value);
  if(kind==='host')validateHost(batch);
  else validateBatch(manifest,revision,batch);
  const body=JSON.stringify(batch);
  requireThat(Buffer.byteLength(body)<=(kind==='host'?4096:8192),'payload_too_large');
  return Object.freeze({body,match(ack){
    if(kind==='business')matchBatchReceipt(batch,ack);
    else requireThat(exact(ack,['stream_id','sequence','status'])&&ack.stream_id===batch.stream_id&&
      ack.sequence===batch.sequence&&['duplicate','stored'].includes(ack.status),'receipt_mismatch');
    return ack.status;
  }});
}
export function hostPacket(stream_id,sequence,{observed_at,values}){
  return packet('host',{schema_version:1,stream_id,sequence,observed_at,values});
}

// The caller pins the expected project, environment, plan revision and lifetime
// independently of the server receipt. Matching the receipt is not a signature check.
export function reporter(expected,proposal,active){
  const {manifest,environment}=validateProposal(proposal);
  scope(expected.project_key,expected.environment);
  requireThat(expected.project_key===manifest.project_key&&environment===expected.environment,'unexpected_scope');
  const plan=matchReceipt(proposal,active);
  requireThat(plan.state==='active'&&plan.plan_revision===expected.plan_revision,'plan_mismatch');
  const expires=expected.expires_at;
  requireThat(Number.isSafeInteger(expires)&&expires>0,'invalid_expiration');
  return (stream_id,sequence,observations,now=Date.now())=>{
    requireThat(Number.isSafeInteger(now)&&now>=0&&now<expires,'plan_expired');
    return businessPacket(manifest,plan.plan_revision,stream_id,sequence,observations);
  };
}

// A local binding is enough to spool. The sender must check the active receipt before transmission.
export function businessPacket(manifest,plan_revision,stream_id,sequence,observations){
  requireThat(Array.isArray(observations)&&observations.length>0&&observations.length<=32,'invalid_observations');
  const events=observations.map(item=>{
    requireThat(exact(item,['id','sample']),'invalid_observation_fields');
    const d=manifest.definitions.find(d=>d.id===item.id);
    requireThat(d,'undeclared_definition');
    return {definition_id:d.id,definition_version:d.version,resource_key:d.resource,sample:item.sample};
  });
  return packet('business',{schema_version:2,stream_id,sequence,plan_revision,events},manifest,plan_revision);
}

export function timeline(paths){
  requireThat(paths.length>=2&&paths.length<=32,'baseline_required');
  const known=new Map(),result=[];
  let previous;
  for(const path of paths){
    const current=review(path);
    if(previous){
      const changes=compare(previous,current);
      const restored=changes.added.filter(key=>known.has(key));
      for(const key of restored){
        const last=known.get(key);
        // Retiring a definition cannot erase its prior version or semantics.
        compare(last,current);
      }
      const added=changes.added.filter(key=>!known.has(key));
      result.push({...changes,added,restored,fromSha256:previous.report.sha256,toSha256:current.report.sha256});
    }
    for(const d of current.manifest.definitions)known.set(d.id,current);
    previous=current;
  }
  return result;
}
