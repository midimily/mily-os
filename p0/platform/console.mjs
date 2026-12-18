// Fixed server-side binding. The browser supplies only an authenticated session
// and business locator. A business grant alone must never imply resource access.
import {demand} from '../identity/policy.mjs';
import {dashboard} from './dashboard.mjs';

export function monitoringConsole({identity,registry,analysis,bindings,approval,clock=Date.now}) {
  const directory=structuredClone(bindings);
  function access(session,scope) {
    const fence=identity.beginBusinessMonitoringRead(session,scope);
    const matches=directory.filter(b=>b.subject===fence.subject&&b.businessId===fence.business.id&&
      b.environment===fence.business.environment);
    demand(matches.length===1,403,'resource_access_denied');
    const binding=matches[0];
    const check=()=>{
      const allowed=registry.resourceScope(binding.reader,approval);
      demand(binding.businessId===allowed.businessId&&binding.environment===allowed.environment&&
        binding.installationId===allowed.installationId&&Array.isArray(binding.resources)&&
        allowed.resources.every(key=>binding.resources.includes(key)),403,'resource_access_denied');
      identity.finishBusinessMonitoringRead(session,fence);
      return allowed;
    };
    return {binding,check};
  }
  function snapshot(session,scope,render) {
    const {binding,check}=access(session,scope);
    check();
    const result=render(registry.dashboard(binding.reader,clock(),approval));
    check();
    return result;
  }
  return {
    available(session,scope) {
      access(session,scope).check();
      return true;
    },
    snapshot:(session,scope)=>snapshot(session,scope,data=>data),
    diagnostics(session,scope,now) {
      const {binding,check}=access(session,scope);
      check();
      const result=registry.diagnostics(binding.reader,now,approval);
      check();
      return result;
    },
    view:(session,scope)=>snapshot(session,scope,dashboard),
    async rank(session,scope) {
      const {binding,check}=access(session,scope);
      function allowed() {
        const resources=check();
        return Boolean(binding.analyst)&&registry.permitsAnalysis(binding.analyst,resources);
      }
      demand(allowed(),403,'analysis_denied');
      if(!analysis) return {status:'local_only',reason:'disabled'};
      const result=await analysis.session(binding.analyst,allowed)();
      demand(allowed(),403,'analysis_denied');
      return result;
    }
  };
}
