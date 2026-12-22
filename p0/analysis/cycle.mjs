import {createHash} from 'node:crypto';
import {readResponse} from './openai.mjs';
import {cycleModel,cycleScope,cycleMs,knownCode,validSelection} from '../platform/cycle.mjs';
import {reservationTerms,withinBudget} from './cost.mjs';

const hash=text=>createHash('sha256').update(text).digest('hex');
const policy=Object.freeze({mode:'five_minute',model:cycleModel,inputRate:200,outputRate:1250,
  inputCeiling:8192,dailyCalls:288});
export function requestFor(codes){
  if(!Array.isArray(codes)||!codes.length||codes.length>24||!codes.every(knownCode)||
      new Set(codes).size!==codes.length||(codes.includes('observe')&&codes.length>1))throw Error('invalid_codes');
  const body=JSON.stringify({model:cycleModel,store:false,tools:[],service_tier:'default',
    reasoning:{effort:'none'},max_output_tokens:256,
    instructions:'Triage one monitoring interval. Rank up to three distinct supplied codes for the operator. Prioritize confirmed outages and delivery failures, then stalled work and stale or incomplete evidence. Missing success evidence is not a failure. Never infer health.',
    input:JSON.stringify(codes),text:{format:{type:'json_schema',name:'triage',strict:true,
      schema:{type:'object',additionalProperties:false,required:['priority'],properties:{
        priority:{type:'array',items:{type:'string',enum:codes},minItems:1,maxItems:3}}}}}});
  if(Buffer.byteLength(body)>3072)throw Error('input_size');
  return body;
}
export async function analyzeCycle({sample,ledger,key,clock=Date.now,transport=fetch}){
  const now=clock(),slot=Math.floor(now/cycleMs);
  if(sample?.scope!==cycleScope||!Number.isSafeInteger(sample.at)||sample.at>now||now-sample.at>15000||
    !Number.isSafeInteger(sample.until)||sample.until<=now+20000||sample.until>now+30*86400000||
    typeof sample.binding!=='string'||!/^[a-f0-9]{64}$/.test(sample.binding))throw Error('invalid_binding');
  const body=requestFor(sample.codes);
  const terms={...policy,validUntil:sample.until};
  const result=(state,priority=[])=>({scope:cycleScope,at:sample.at,until:sample.until,
    binding:sample.binding,model:cycleModel,state,priority});
  const status=ledger.status(now);
  if(status.pending)return result('pending');
  if(!withinBudget(status,reservationTerms(terms)))return result('limit');
  const secret=key();
  if(typeof secret!=='string'||!/^sk-[a-zA-Z0-9_-]{20,512}$/.test(secret))return result('key');
  // The durable id survives reboots, grant rotation and service restarts.
  const id=hash('mily-cycle-v1/'+cycleScope+'/'+slot);
  const budget=ledger.budget(hash(cycleScope),terms);
  try{budget.reserve(id,now);}catch(e){
    if(e.message==='budget_exhausted')return result('limit');
    if(e.message==='blocked_or_repeated')return result(ledger.status(now).pending?'pending':'repeated');
    throw e;
  }
  try{
    const response=await transport('https://api.openai.com/v1/responses',{method:'POST',redirect:'error',
      credentials:'omit',signal:AbortSignal.timeout(15000),body,
      headers:{'content-type':'application/json',authorization:'Bearer '+secret}});
    const {usage,answer,status:outcome}=await readResponse(response,cycleModel);
    budget.settle(id,usage);
    if(clock()>=sample.until||outcome!=='complete'||!answer||Object.keys(answer).join()!=='priority'||
      !validSelection(answer.priority,sample.codes))return result('invalid');
    return result('ranked',answer.priority);
  }catch{
    // No retry after a network failure. Keep the maximum reservation across month boundaries.
    return result('pending');
  }
}
