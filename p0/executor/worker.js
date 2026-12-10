// Trusted child bootstrap; the dynamic module never receives this worker's bindings.
import { WorkerEntrypoint } from 'cloudflare:workers';
let resolveTrace, used=false;
export class Capture extends WorkerEntrypoint {
  tail(traces) {
    // Same distinction as upstream CodeModeTailLoopback: verify() is not the execution result.
    const runs=traces.filter(trace=>trace.event?.rpcMethod==='run');
    if(runs.length)resolveTrace?.(runs);
  }
}
export default {
  async fetch(request,env,ctx) {
    if(request.method!=='POST' || request.headers.get('authorization')!=='Bearer '+env.KEY || used)
      return new Response('refused',{status:403});
    used=true;
    const {code}=await request.json();
    const trace=new Promise(resolve=>{resolveTrace=resolve});
    try {
      const entry=env.LOADER.load({compatibilityDate:'2026-02-01',compatibilityFlags:['disallow_importable_env'],
        mainModule:'harness.js',modules:{'harness.js':env.HARNESS,'agent.js':code},env:{},
        globalOutbound:null,tails:[ctx.exports.Capture({props:{}})]}).getEntrypoint();
      await entry.verify();
      // Non-secret lifecycle marker for the host; no prompts, code or credentials are logged.
      console.log('MILY_EXECUTOR_ENTERED');
      let error;
      try { await entry.run(); } catch(value) {error=String(value).slice(0,4096)}
      const traces=await Promise.race([trace,scheduler.wait(500).then(()=>null)]);
      if(!traces) return Response.json({ok:false,error:'TRACE_UNAVAILABLE',output:''});
      const output=traces.flatMap(t=>t.logs).map(log=>log.message.map(part=>typeof part==='string'?part:JSON.stringify(part)).join(' ')).join('\n')+(error?'\nUncaught exception: '+error:'');
      if(new TextEncoder().encode(output).length>16384)return Response.json({ok:false,error:'OUTPUT_LIMIT',output:''});
      return Response.json({ok:!error,error:error?'CODE_ERROR':null,output:output||'(function succeeded with no output)'});
    } catch(error) {
      return Response.json({ok:false,error:'CODE_ERROR',output:String(error).slice(0,4096)});
    } finally {resolveTrace=undefined}
  }
};
