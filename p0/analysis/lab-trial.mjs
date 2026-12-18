// This module is outside the alpha bundle. Only the test harness supplies a simulation.
import {createHash} from 'node:crypto';
import {readBusinessMonitoring} from '../identity/monitoring.mjs';
import {productRepository} from '../alpha/overview.mjs';

const lab = Object.freeze({businessId:'analysis-lab',environment:'test'});
const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const local = reason => ({status:'local_only',reason});

async function prepare({store,receiver,token,clock,permitted}) {
  if (permitted() !== true) return null;
  const {subject} = store.describeSession(token);
  const revision = store.authorizationFence();
  const view = await readBusinessMonitoring(store,productRepository(receiver),token,lab,clock);
  if (!view.coverage.failed || view.coverage.expired || view.source.state !== 'enabled' ||
      view.checks.some(c=>c.reason==='clock_skew')) return null;
  // Reconstruct from receiver-owned enums. Values, source metadata and identifiers stay local.
  const references = new Map();
  const checks = view.checks.filter(c=>c.reason==='fresh').map((c,i)=>{
    const ref='C'+(i+1);
    references.set(ref,c);
    return {ref,check:c.checkId,status:c.status};
  });
  const payload = {intent:'prioritize_failed_checks',count:view.coverage.applicable,checks};
  const fingerprint = digest([lab,subject,revision,view.checks]);
  if (permitted() !== true || view.nextExpiry <= clock() || store.authorizationFence() !== revision) return null;
  return {fingerprint,payload,references,expiresAt:view.nextExpiry};
}

// The simulated model can only rank failed checks. It never sets health or supplies executable text.
function validate(answer,refs) {
  if (!answer || Object.keys(answer).join() !== 'priority' || !Array.isArray(answer.priority)) return false;
  const ids=answer.priority;
  return ids.length>0 && ids.length<=3 && new Set(ids).size===ids.length &&
    ids.every(id=>typeof id==='string' && refs.get(id)?.status==='fail');
}

// One trusted lab policy and one login per session. No shared or persistent response cache.
// A changed policy gets a new session. Existing one-shot callers still exercise the ledger.
export const exercise = options => run(options, null);

export function createLabSession(options) {
  const fixed = Object.freeze({...options});
  const cache = {entry:null};
  return () => run(fixed, cache);
}

async function run(options, cache) {
  const {enabled=false,simulate,budget,clock=Date.now,timeoutMs=1000} = options;
  if (enabled !== true || typeof simulate!=='function') return local('disabled');
  if (!Number.isInteger(timeoutMs) || timeoutMs<1 || timeoutMs>5000) return local('invalid_timeout');
  let initial;
  try { initial=await prepare({...options,clock}); } catch {
    if (cache) cache.entry=null;
    return local('scope_unavailable');
  }
  if (cache?.entry) {
    const {fingerprint,expiresAt,priority}=cache.entry;
    // prepare() performed a fresh, audited, scoped read. Unknown or stale evidence never hits.
    if (initial?.fingerprint===fingerprint && clock()<expiresAt) {
      return {status:'simulated',cached:true,units:0,priority:[...priority]};
    }
    cache.entry=null;
  }
  if (!initial) return local('local_explanation');
  // One fixed lab intent and scope. No prompt, network address, credentials or production switches.
  const id=digest([initial.fingerprint,initial.payload.intent]);
  try { budget.reserve(id,clock()); } catch { return local('budget_refused'); }
  const controller = new AbortController();
  let timer,reply;
  try {
    const current=await prepare({...options,clock});
    if (current?.fingerprint!==initial.fingerprint) {
      budget.settle(id,{input:0,output:0});
      return local('changed_before_call');
    }
    const deadline = new Promise((_,reject)=>{
      timer=setTimeout(()=>{reject(Error('deadline'));controller.abort()},timeoutMs);
    });
    reply=await Promise.race([deadline,simulate(initial.payload,controller.signal)]);
  } catch (error) {
    if (controller.signal.aborted) return local('timeout');
    if (error?.status===401) return local('authentication');
    if (error?.status===429) return local(error.code==='quota'?'quota':'rate_limited');
    return local('simulation_failed');
  } finally { clearTimeout(timer); }
  // Account even for a refusal, invalid result, or revoked grant. Ambiguous usage retains the hold.
  let units;
  try { units=budget.settle(id,reply?.usage); } catch {return local('unverified_usage')}
  if (reply.status!=='complete' || !validate(reply.answer,initial.references)) return local('invalid_reply');
  const ranked=[...reply.answer.priority];
  try {
    const current=await prepare({...options,clock});
    if (current?.fingerprint!==initial.fingerprint) return local('changed_after_call');
    const priority=ranked.map(id=>current.references.get(id).checkId);
    if (cache) cache.entry={fingerprint:current.fingerprint,expiresAt:current.expiresAt,priority:[...priority]};
    return {status:'simulated',units,priority};
  } catch {return local('scope_unavailable')}
}
