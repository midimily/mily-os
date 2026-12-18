// Shared ranking guard. Only the platform adapter supplies a live provider.
// No public route, user prompt, credentials or provider HTTP code in this file.
import {createHash, randomBytes} from 'node:crypto';

const local = reason => ({status:'local_only', reason});
const intent = 'prioritize_findings';
const actionable = new Set(['failed_outcomes','unknown_outcomes','backlog']);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hash = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const time = n => Number.isSafeInteger(n) && n >= 0;
const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) &&
  Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k));

function project(view, now) {
  if (view.mode !== 'local_rules' || !hash(view.planRevision) || !time(view.coverage?.expected) ||
      !time(view.evaluatedAt) || !time(now) || now < view.evaluatedAt) return null;
  const rows = [];
  for (const f of view.findings) {
    if (!actionable.has(f.code) || !['fresh','partial'].includes(f.quality)) continue;
    if (!hash(f.evidenceId) || !Number.isSafeInteger(f.check) || f.check < 1 ||
        f.check > view.coverage.expected || !time(f.observedAt) || f.observedAt > now+5000 ||
        !time(f.expiresAt) || f.expiresAt <= now) return null;
    rows.push({check:f.check, code:f.code, evidenceId:f.evidenceId, quality:f.quality,
      observedAt:f.observedAt, expiresAt:f.expiresAt});
  }
  // Do not silently truncate the ranking candidates. Healthy and missing readings cannot trigger work.
  if (!rows.length || rows.length > 32) return null;
  return {rows, id:digest(['e033',intent,view.scope,view.planRevision,rows])};
}

function request(rows) {
  const refs = new Map();
  const findings = rows.map(({code}, index) => {
    const ref = randomBytes(12).toString('hex');
    refs.set(ref,index);
    return {ref,code};
  });
  return {payload:{intent,findings}, refs};
}

function validate(reply, refs) {
  if (!exact(reply, ['status','answer','usage']) || reply.status !== 'complete' ||
      !exact(reply.usage, ['input','output']) || !exact(reply.answer, ['priority'])) return null;
  const order = reply.answer.priority;
  if (!Array.isArray(order) || !order.length || order.length > 3 || Object.keys(order).length !== order.length ||
      new Set(order).size !== order.length || ![...order].every(ref => refs.has(ref))) return null;
  return order.map(ref => refs.get(ref));
}

function result(rows, indexes, units, cached, status) {
  // Only a fresh authorized read can turn validated indexes into local evidence references.
  const priority = indexes.map(index => {
    const {check,code,evidenceId} = rows[index];
    return {check,code,evidenceId};
  });
  return {status, cached, units, priority};
}

export function createRankingSession({
  registry, token, clock=Date.now, enabled=false, permitted, simulate, provider, budget, timeoutMs=1000
}) {
  // One immutable credential per closure. The single cache entry never contains model output text.
  const invoke=provider??simulate;
  const status=provider?'ranked':'simulated';
  let cache;
  function read() {
    if (typeof permitted !== 'function' || permitted() !== true) return null;
    const view = registry.explain(token,clock());
    return project(view,clock());
  }

  return async function rank() {
    if (enabled !== true || typeof invoke !== 'function') return local('disabled');
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 5000) return local('invalid_timeout');
    let first;
    try { first = read(); } catch { cache = null; return local('scope_unavailable'); }
    if (first && cache?.id === first.id) return result(first.rows,cache.indexes,0,true,status);
    cache = null;
    if (!first) return local('local_explanation');
    if (typeof budget?.settle !== 'function') return local('budget_refused');
    const {id,rows} = first;
    const {payload,refs} = request(rows);
    try { budget.reserve(id,clock()); } catch { return local('budget_refused'); }

    let current;
    try { current = read(); } catch { current = null; }
    if (current?.id !== id) {
      try { budget.settle(id,{input:0,output:0}); } catch { return local('unverified_usage'); }
      return local('changed_before_call');
    }
    const controller = new AbortController();
    const stopAt = performance.now() + timeoutMs;
    let timer, reply;
    try {
      const deadline = new Promise((_,reject) => {
        timer = setTimeout(() => { reject(Error('deadline')); controller.abort(); }, timeoutMs);
      });
      reply = await Promise.race([deadline,invoke(payload,controller.signal)]);
    } catch {
      return local(controller.signal.aborted ? 'timeout' : provider?'provider_unverified':'simulation_failed');
    } finally { clearTimeout(timer); }

    // Missing usage retains the worst-case hold. Charge known usage even on revoked or invalid results.
    const late = performance.now() >= stopAt;
    let units, indexes;
    try { units = budget.settle(id,reply?.usage); } catch { return local('unverified_usage'); }
    // A synchronous simulator may return late without yielding to the deadline timer.
    if (late) return local('timeout');
    try { indexes = validate(structuredClone(reply),refs); } catch { return local('invalid_reply'); }
    if (!indexes) return local('invalid_reply');
    try { current = read(); } catch { current = null; }
    if (current?.id !== id) return local('changed_after_call');
    cache = {id,indexes};
    return result(current.rows,indexes,units,false,status);
  };
}
