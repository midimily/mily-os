// Test-only model transport. SSE framing follows pinned cloudflare-os integration-tests/src/mock-model.ts.
// No request forwards to a vendor. Raw prompts/credentials are never persisted or logged.
import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
const route = url => url.protocol === 'https:' && url.hostname === 'api.cloudflare.com' && !url.port &&
  !url.search && !url.username && !url.password && url.pathname === '/client/v4/accounts/mily-p0-scripted/ai/v1/chat/completions';
const json = value => Response.json(value, {headers:{'cache-control':'no-store'}});
const event = value => 'data: '+JSON.stringify(value)+'\n\n';
function stream(step, id) {
  const base={id:'mily-p0-'+id,object:'chat.completion.chunk',created:0,model:'scripted'};
  const calls=step.toolCalls ?? (step.toolCall?[step.toolCall]:[]);
  const delta=typeof step.text==='string'?{role:'assistant',content:step.text}:{role:'assistant',tool_calls:calls.map((call,index)=>({index,id:call.id,type:'function',function:{name:call.name,arguments:JSON.stringify(call.arguments)}}))};
  return new Response(event({...base,choices:[{index:0,delta,finish_reason:null}]})+
    event({...base,choices:[{index:0,delta:{},finish_reason:calls.length?'tool_calls':'stop'}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}})+'data: [DONE]\n\n',
    {headers:{'content-type':'text/event-stream'}});
}
export class ScriptedModel extends DurableObject {
  async fetch(request) {
    const url=new URL(request.url);
    if(url.pathname==='/plan' && request.method==='POST') {
      const plan=await request.json();
      if(!Array.isArray(plan)||plan.length>20)return new Response('invalid_plan',{status:400});
      this.ctx.storage.kv.put('plan',plan);this.ctx.storage.kv.put('report',{requests:[],auxiliary:0,unexpected:0,remaining:plan.length});
      return json({configured:true});
    }
    const report=this.ctx.storage.kv.get('report')??{requests:[],auxiliary:0,unexpected:0,remaining:0};
    if(url.pathname==='/report' && request.method==='GET')return json(report);
    if(!route(url)||request.method!=='POST') {
      return new Response('P0_NETWORK_DENIED',{status:403});
    }
    const body=await request.json();
    const only=body.messages?.length===1?body.messages[0]:null;
    if(only?.role==='user' && typeof only.content==='string' && only.content.startsWith('Generate a brief, descriptive title')) {
      report.auxiliary++;this.ctx.storage.kv.put('report',report);return stream({text:'P0 synthetic calculation'},'title');
    }
    report.requests.push({tools:(body.tools??[]).map(value=>value.function.name),
      results:(body.messages??[]).filter(value=>value.role==='tool').map(value=>({id:value.tool_call_id,content:String(value.content).slice(0,4096)}))});
    const plan=this.ctx.storage.kv.get('plan')??[],step=plan.shift();report.remaining=plan.length;
    if(!step)report.unexpected++;
    this.ctx.storage.kv.put('plan',plan);this.ctx.storage.kv.put('report',report);
    if(!step)return new Response('unscripted_model_request',{status:500});
    if(step.pending) {await scheduler.wait(30000);return new Response('scripted_timeout',{status:504});}
    if(step.error)return new Response('scripted_provider_unavailable',{status:503});
    return stream(step,report.requests.length);
  }
}
/** Separate loopback fixture control; never a public Workshop route or dynamic-worker binding. */
export class ModelControl extends WorkerEntrypoint {
  fetch(request) {
    if(!['/plan','/report'].includes(new URL(request.url).pathname))return new Response('not_found',{status:404});
    return this.env.MOCK.getByName('suite').fetch(request);
  }
}
export default {
  fetch(request,env) {
    // Control paths must not be reachable by the Workshop's outbound network capability.
    if(!route(new URL(request.url))||request.method!=='POST')return new Response('P0_NETWORK_DENIED',{status:403});
    return env.MOCK.getByName('suite').fetch(request);
  },
};
