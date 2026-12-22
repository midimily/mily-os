// Called from vite-ai's independent low-priority timer. The host supplies a
// verified grant, a bounded source, a pressure guard, and a durable one-slot queue.
import {botBatch,botManifest,botScope,checkBotWindow} from './bot-source.mjs';
import {validateSample} from './contract.mjs';
import {parseJson} from './input.mjs';

const origin='https://mily.midimily.com:8447';
const check=ok=>{if(!ok)throw Error('bot_send_refused');};
const exact=(object,keys)=>object&&Object.keys(object).sort().join(',')===keys.split(' ').sort().join(',');
import manifest from '../../docs/integration/e049/manifest.json' with {type:'json'};
const [definition]=manifest.definitions;
export async function reportBot({grant,queue,collect,admitted,transport=fetch,clock=Date.now}){
  const checkNow=()=>check(grant.issuedAt<=clock()&&grant.expiresAt>clock()+5000&&admitted()===true);
  check(Object.entries(botScope).every(([k,v])=>grant?.[k]===v)&&grant.manifestSha256===botManifest&&
    /^[a-f0-9]{64}$/.test(grant.token)&&/^[a-f0-9]{64}$/.test(grant.plan)&&
    Number.isSafeInteger(grant.issuedAt)&&Number.isSafeInteger(grant.expiresAt)&&
    grant.expiresAt-grant.issuedAt<=30*86400000);
  async function request(body){
    checkNow();
    const response=await transport(origin+(body?'/collector/v2/batches':'/v2/plans/active'),{
      signal:AbortSignal.timeout(4500),credentials:'omit',redirect:'error',method:body?'POST':'GET',
      headers:{authorization:'Bearer '+grant.token,...(body?{'content-type':'application/json'}:{})},body});
    check(response.status===200&&/^application\/json(;|$)/i.test(response.headers.get('content-type')??''));
    const parts=[];let size=0;
    for await(const chunk of response.body){
      size+=chunk.length;check(size<=4096);parts.push(chunk);
    }
    return parseJson(Buffer.concat(parts));
  }
  const plan=await request();
  check(plan.format===1&&plan.project_key===botScope.businessId&&plan.environment===botScope.environment&&
    plan.base_sha256===null&&plan.revision==='1.0.0'&&plan.state==='active'&&plan.reason===null&&
    plan.manifest_sha256===botManifest&&plan.plan_revision===grant.plan);
  checkNow();
  const until=Math.floor(clock()/300000)*300000;
  const state=await queue.read();
  let batch=state.pending;
  if(batch==null){
    if(state.lastWindow===until)return {status:'already_confirmed'};
    check(Number.isSafeInteger(state.lastWindow)&&state.lastWindow>=0&&state.lastWindow<until);
    const {rows,complete,authorizedTenants}=await collect({from:until-300000,until,limit:2001});
    checkNow();
    batch=botBatch({rows,complete,authorizedTenants,until,now:clock(),scope:botScope,plan:grant.plan,
      stream:state.stream,sequence:state.nextSequence});
    await queue.save(batch);
  }
  // A damaged spool cannot become a channel for additional fields.
  const body=JSON.stringify(batch);
  check(Buffer.byteLength(body)<=2048);
  batch=parseJson(Buffer.from(body));
  check(exact(batch,'schema_version stream_id sequence plan_revision events')&&batch.schema_version===2&&
    batch.plan_revision===grant.plan&&typeof batch.stream_id==='string'&&/^[a-f0-9]{32}$/.test(batch.stream_id)&&
    batch.stream_id===state.stream&&batch.sequence===state.nextSequence&&Number.isSafeInteger(batch.sequence)&&
    batch.sequence>0&&Array.isArray(batch.events)&&batch.events.length===1);
  const event=batch.events[0];
  check(exact(event,'definition_id definition_version resource_key sample')&&event.definition_id===definition.id&&
    event.definition_version===definition.version&&event.resource_key===definition.resource);
  validateSample(definition,event.sample);
  checkBotWindow(batch);
  check(event.sample.window_end<=until&&event.sample.observed_at<=clock());
  const ack=await request(body);
  check(ack.plan_revision===grant.plan&&ack.stream_id===batch.stream_id&&ack.sequence===batch.sequence&&
    ['stored','duplicate'].includes(ack.status));
  await queue.confirm(batch.sequence,event.sample.window_end);
  return {status:ack.status,sequence:batch.sequence,windowEnd:event.sample.window_end};
}
