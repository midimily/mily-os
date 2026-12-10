import { demand } from './policy.mjs';

/** The repository receives only immutable server scope. Recheck authorization after all awaits, including empty reads. */
export async function readWorkspaceMonitoring(store,verify,repository,token,id,credential,clock=Date.now){
  const fence=store.beginWorkspaceRead(token,id,credential);
  const proof=await verify(credential,id);
  store.finishWorkspaceRead(token,id,credential,fence,proof);
  const scope=Object.freeze({businessId:fence.business_id,environment:fence.environment});
  const snapshot=await repository.read(scope,clock());
  // Commit the read audit before releasing data; no cache or fallback on an unavailable verifier/store.
  store.finishMonitoringRead(token,id,credential,fence,proof);
  return {workspaceId:id,...snapshot};
}

/** User chooses a locator, never an authority: the grant join determines repository scope. */
export async function readBusinessMonitoring(store,repository,token,requestedScope,clock=Date.now) {
  const fence=store.beginBusinessMonitoringRead(token,requestedScope);
  const scope=Object.freeze({businessId:fence.business.id,environment:fence.business.environment});
  const snapshot=await repository.read(scope,clock());
  demand(snapshot?.scope?.businessId===scope.businessId && snapshot.scope.environment===scope.environment,503,'monitor_scope_mismatch');
  const business=store.finishBusinessMonitoringRead(token,fence);
  return {...snapshot,business};
}
