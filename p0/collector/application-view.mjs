import {assessHealth} from '../../packages/monitoring-domain/src/health.ts';
const ids=['service','live','ready','task-heartbeat','task-success','task-backlog','task-oldest'];
export function applicationView(scope,installation,plan,row,now){
 const data=row?JSON.parse(row.body):null,v=data?.values,t=v?.task;
 const sourceTime=row?.observed??null,taskTime=t?Math.min(sourceTime,t.observed_at):null;
 const taskReason=v?.taskError??'not_configured';
 const definitions=[
  ['service',v?.service?.state??'unknown',v?.service?.reason??'not_configured',sourceTime,plan?.ttlMs,v?.service?.state??null],
  ['live',v?.live?.state??'unknown',v?.live?.reason??'not_configured',sourceTime,plan?.ttlMs,v?.live?.state??null],
  ['ready',v?.ready?.state??'unknown',v?.ready?.reason??'not_configured',sourceTime,plan?.ttlMs,v?.ready?.state??null],
  ['task-heartbeat',t?.last_heartbeat_at===null||!t?'unknown':'pass',taskReason,t?.last_heartbeat_at,plan?.heartbeatTtlMs,t?.last_heartbeat_at??null],
  ['task-success',t?.last_success_at===null||!t?'unknown':'pass',taskReason,t?.last_success_at,plan?.successTtlMs,t?.last_success_at??null],
  ['task-backlog',t?.backlog===null||!t?'unknown':t.backlog<=plan.maxBacklog?'pass':'fail',taskReason,taskTime,plan?.ttlMs,t?.backlog??null],
  ['task-oldest',t?.oldest_pending_age_seconds===null||!t?'unknown':t.oldest_pending_age_seconds<=plan.maxPendingAgeSeconds?'pass':'fail',taskReason,taskTime,plan?.ttlMs,t?.oldest_pending_age_seconds??null]
 ];
 const expected=[],observations=[],details=[];
 for(const [id,state,reason,metricAt,ttl,value] of definitions){
  const sourceAt=id.startsWith('task-')?taskTime:sourceTime;
  const observedAt=metricAt==null||sourceAt==null?null:Math.min(metricAt,sourceAt);
  // Both the envelope/summary and the underlying heartbeat or success must still be fresh.
  const expiresAt=observedAt===null?null:Math.min(sourceTime+plan.ttlMs,sourceAt+plan.ttlMs,metricAt+ttl);
  const lifetime=expiresAt===null?plan?.ttlMs??180000:Math.max(1,expiresAt-observedAt);
  expected.push({id,required:true,critical:!id.startsWith('task-'),applicable:true,ttlMs:lifetime});
  if(row&&observedAt!==null){const skew=row.observed>row.received+5000||(id.startsWith('task-')&&t&&t.observed_at>Math.min(row.observed,row.received)+5000)||metricAt>Math.min(sourceAt,row.received)+5000;observations.push({checkId:id,observedAt,receivedAt:row.received,quality:skew?'clock_skew':state==='unknown'?'invalid':'valid',outcome:state==='fail'?'fail':'pass',evidenceId:`${installation.id}:${row.stream}:${row.sequence}:${id}`})}
  details.push({observedAt,receivedAt:row?.received??null,value,sourceReason:reason});
 }
 const a=assessHealth(expected,observations,now,5000);
 return{scope:{...scope},dataMode:'installed_application',summaryScope:'configured-application-only',source:{installationId:installation?.id??null,state:!installation?'not_connected':!installation.enabled?'revoked':!plan?'not_adapted':'enabled',serviceUnit:plan?.serviceUnit??null,healthProfile:plan?.healthProfile??null,taskKey:plan?.taskKey??null,restarts:v?.service?.restarts??null},evaluatedAt:now,health:a.status,coverage:{expected:ids.length,applicable:ids.length,fresh:a.checks.filter(c=>c.reason==='fresh').length},checks:expected.map((c,n)=>({...c,...a.checks[n],...details[n]}))};
}
