// Platform only. No import in the collector, public server or integration kit.
import {createHash} from 'node:crypto';
import {createRankingSession} from './e033-ranking.mjs';
import {OUTPUT_LIMIT} from './cost.mjs';
import {parseJson} from '../../tools/monitoring-kit/input.mjs';

const endpoint='https://api.openai.com/v1/responses';
function requestBody(model,projection) {
  const {findings}=projection;
  if(!findings.length||findings.length>32||!findings.every(f=>/^[a-f0-9]{24}$/.test(f.ref)&&
      ['backlog','failed_outcomes','unknown_outcomes'].includes(f.code))) throw Error('invalid_projection');
  return JSON.stringify({model,service_tier:'default',store:false,tools:[],max_output_tokens:OUTPUT_LIMIT,
    instructions:'Rank the supplied operational findings for investigation. Prioritize confirmed failures, then uncertain results and backlog. Return one to three distinct supplied refs. Never infer health.',
    input:JSON.stringify(findings.map(({ref,code})=>({ref,code}))),
    text:{format:{type:'json_schema',name:'investigation_order',strict:true,
      schema:{type:'object',additionalProperties:false,required:['priority'],
        properties:{priority:{type:'array',items:{type:'string',enum:findings.map(f=>f.ref)},minItems:1,maxItems:3}}}}}});
}
export async function readResponse(res,model) {
  if(res.status!==200||!/^application\/json(?:;|$)/i.test(res.headers.get('content-type')??'')) {
    await res.body?.cancel();
    throw Error('provider_failed');
  }
  const chunks=[];
  let bytes=0;
  for await(const chunk of res.body) {
    if((bytes+=chunk.length)>32768) throw Error('oversize_response');
    chunks.push(chunk);
  }
  const data=parseJson(Buffer.concat(chunks));
  const u=data?.usage;
  if(data?.model!==model||(data.service_tier!==undefined&&data.service_tier!=='default')||
    !Number.isSafeInteger(u?.input_tokens)||u.input_tokens<=0||
    !Number.isSafeInteger(u.output_tokens)||u.total_tokens!==u.input_tokens+u.output_tokens)
    throw Error('unverified_usage');
  const usage={input:u.input_tokens,output:u.output_tokens};
  const invalid={status:'invalid',usage,answer:null};
  if(data.status!=='completed'||data.error||!Array.isArray(data.output)||
    data.output.some(r=>!['reasoning','message'].includes(r?.type))) return invalid;
  const messages=data.output.filter(r=>r.type==='message'),m=messages[0];
  if(messages.length!==1||m.role!=='assistant'||m.status!=='completed'||!Array.isArray(m.content)||
    m.content.length!==1||m.content[0]?.type!=='output_text'||typeof m.content[0].text!=='string') return invalid;
  try {return {status:'complete',usage,answer:parseJson(Buffer.from(m.content[0].text))};}
  catch {return invalid;}
}

// Construct once per server-side analyst session. Only the platform operator can
// supply policy, price, key source or a test transport. The client has no prompt.
export function openaiAnalysis({registry,token,scope,policy,ledger,key,permitted,clock=Date.now,transport=fetch}) {
  if(policy?.enabled!==true) return async()=>({status:'local_only',reason:'disabled'});
  const fixed=structuredClone(scope);
  const {model,validUntil}=policy;
  const scopeId=createHash('sha256').update(JSON.stringify([fixed.businessId,fixed.environment,fixed.installationId])).digest('hex');
  const budget=ledger.budget(scopeId,policy);
  const run=createRankingSession({
    registry,token,clock,budget,enabled:true,timeoutMs:5000,
    permitted:()=>clock()<validUntil && permitted()===true && registry.permitsAnalysis(token,fixed),
    provider:async(projection,signal)=>{
      const body=requestBody(model,projection);
      const secret=key();
      if(typeof secret!=='string'||!/^sk-[a-zA-Z0-9_-]{20,512}$/.test(secret)) throw Error('invalid_key');
      const res=await transport(endpoint,{method:'POST',signal,redirect:'error',credentials:'omit',
        headers:{'content-type':'application/json',authorization:'Bearer '+secret},body});
      return readResponse(res,model);
    }
  });
  return async()=>{
    const result=await run();
    if(result.status==='ranked') return {status:'ranked',cached:result.cached,costNanoUsd:result.units,priority:result.priority};
    return result;
  };
}
