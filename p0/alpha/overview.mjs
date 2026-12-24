import {demand} from '../identity/policy.mjs';
import {evaluateProduct,groups} from './product.mjs';

function project(view, scope, now, mode, summary, ids) {
  demand(view?.scope?.businessId === scope.businessId && view.scope.environment === scope.environment &&
    view.evaluatedAt === now && view.dataMode === mode && view.summaryScope === summary &&
    view.source && Array.isArray(view.checks) && view.checks.length === ids.length, 503, 'invalid_product_source');
  return ids.map(id => {
    const c = view.checks.find(row => row.checkId === id);
    demand(c && Number.isSafeInteger(c.ttlMs) && c.ttlMs > 0, 503, 'invalid_product_check');
    const {checkId,status,reason,ttlMs,observedAt,receivedAt} = c;
    const fresh = reason === 'fresh';
    const expiresAt = observedAt === null || receivedAt === null ? null : Math.min(observedAt,receivedAt) + ttlMs;
    demand(fresh ? view.source.state === 'enabled' && (status === 'pass' || status === 'fail') &&
      c.evidenceId && c.value != null && Number.isSafeInteger(expiresAt) && expiresAt > now
      : status === 'unknown', 503, 'invalid_product_evidence');
    // A missing row has no collector reason. A missing task in a received row can have one.
    return {checkId,status,reason,ttlMs,observedAt,receivedAt,expiresAt,
      sourceReason:receivedAt === null ? null : c.sourceReason ?? null,
      value:fresh ? c.value : null, evidenceId:c.evidenceId ?? null};
  });
}

// Called inside readBusinessMonitoring's grant and audit fence. Both receiver reads are synchronous.
export function productRepository(receiver,planned=false) {
  return {read(scope, now) {
    const host = receiver.read(scope, now);
    const app = receiver.readApplication(scope, now);
    const profile=planned?receiver.installationProfile(scope):undefined;
    const checks=profile==='none'?[]:project(host,scope,now,'installed_host','host-only',groups.host);
    if(!planned||profile==='application')
      checks.push(...project(app,scope,now,'installed_application','configured-application-only',[...groups.service,...groups.task]));
    const {state,installationId} = host.source;
    demand(['enabled','revoked','not_connected'].includes(state) &&
      (state === 'not_connected' ? installationId === null : !!installationId) &&
      installationId === app.source.installationId &&
      (app.source.state === state || (state === 'enabled' && app.source.state === 'not_adapted')),
      503, 'product_installation_mismatch');
    return evaluateProduct({
      scope, dataMode:'installed_product', evaluatedAt:now, maintenance:'unknown',
      ...(planned?{baseProfile:profile}:{}),
      source:{state, applicationState:app.source.state, serviceUnit:app.source.serviceUnit, taskKey:app.source.taskKey},
      checks
    }, now);
  }};
}
