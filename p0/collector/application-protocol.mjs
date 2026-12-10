import {demand} from '../identity/policy.mjs';
export const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const integer=n=>Number.isSafeInteger(n)&&n>=0;
export const taskKey=s=>typeof s==='string'&&/^[a-z][a-z0-9_.-]{0,63}$/.test(s);
export const serviceUnit=s=>typeof s==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.@-]{0,100}\.service$/.test(s);
export const healthProfiles=['gateway-v1','product-v1'];
export const reasons=['ok','not_configured','unsupported','not_found','permission','unavailable','timeout','invalid','http_status','redirect','too_large'];
export function validateTask(s){
 demand(exact(s,['schema_version','task_key','observed_at','last_heartbeat_at','last_success_at','backlog','oldest_pending_age_seconds'])&&s.schema_version===1&&taskKey(s.task_key)&&integer(s.observed_at),400,'invalid_task_summary');
 for(const k of ['last_heartbeat_at','last_success_at','backlog','oldest_pending_age_seconds'])demand(s[k]===null||integer(s[k]),400,'invalid_task_summary');
 for(const k of ['last_heartbeat_at','last_success_at'])demand(s[k]===null||s[k]<=s.observed_at+5000,400,'invalid_task_clock');
 demand(s.backlog!==0||s.oldest_pending_age_seconds===null||s.oldest_pending_age_seconds===0,400,'invalid_task_backlog');
 return Object.fromEntries(['schema_version','task_key','observed_at','last_heartbeat_at','last_success_at','backlog','oldest_pending_age_seconds'].map(k=>[k,s[k]]));
}
export function validatePlan(p){
 demand(exact(p,['serviceUnit','healthProfile','taskKey','ttlMs','heartbeatTtlMs','successTtlMs','maxBacklog','maxPendingAgeSeconds'])&&(p.serviceUnit===null||serviceUnit(p.serviceUnit))&&taskKey(p.taskKey)&&healthProfiles.includes(p.healthProfile),400,'invalid_application_plan');
 for(const k of ['ttlMs','heartbeatTtlMs','successTtlMs'])demand(Number.isSafeInteger(p[k])&&p[k]>=1000&&p[k]<=86400000,400,'invalid_application_plan');
 for(const k of ['maxBacklog','maxPendingAgeSeconds'])demand(integer(p[k]),400,'invalid_application_plan');
 return Object.fromEntries(['serviceUnit','healthProfile','taskKey','ttlMs','heartbeatTtlMs','successTtlMs','maxBacklog','maxPendingAgeSeconds'].map(k=>[k,p[k]]));
}
function reading(r){
 demand(exact(r,['state','reason'])&&['pass','fail','unknown'].includes(r.state)&&reasons.includes(r.reason),400,'invalid_application_reading');
 demand(r.state==='unknown'?r.reason!=='ok':r.state==='pass'?r.reason==='ok':['ok','http_status'].includes(r.reason),400,'invalid_application_reading');return{state:r.state,reason:r.reason};
}
export function validateApplication(s){
 demand(exact(s,['schema_version','stream_id','sequence','observed_at','values'])&&s.schema_version===1&&typeof s.stream_id==='string'&&/^[a-f0-9]{32}$/.test(s.stream_id)&&integer(s.sequence)&&s.sequence>0&&integer(s.observed_at),400,'invalid_application_sample');
 const v=s.values;demand(exact(v,['healthProfile','service','live','ready','task','taskError'])&&healthProfiles.includes(v.healthProfile)&&exact(v.service,['unit','state','reason','restarts'])&&(v.service.unit===null||serviceUnit(v.service.unit))&&(v.service.restarts===null||integer(v.service.restarts))&&reasons.includes(v.taskError),400,'invalid_application_sample');
 demand(v.service.unit!==null||(v.service.state==='unknown'&&v.service.reason==='not_configured'),400,'invalid_unconfigured_service');
 const service={unit:v.service.unit,...reading({state:v.service.state,reason:v.service.reason}),restarts:v.service.restarts};
 demand((v.task===null)===(v.taskError!=='ok'),400,'invalid_task_summary');
 return{schema_version:1,stream_id:s.stream_id,sequence:s.sequence,observed_at:s.observed_at,values:{healthProfile:v.healthProfile,service,live:reading(v.live),ready:reading(v.ready),task:v.task===null?null:validateTask(v.task),taskError:v.taskError}};
}
