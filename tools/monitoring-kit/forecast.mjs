// Offline only. The pinned baseline describes the release, never a live authorization.
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {randomBytes} from 'node:crypto';
import {exact} from '../../p0/collector/application-protocol.mjs';
import {compare,review} from './review.mjs';
import {createProposal,validateProposal,PROPOSAL_BYTES} from './exchange.mjs';
import {readJson} from './input.mjs';

const base=fileURLToPath(new URL('../../docs/integration/examples/vite-ai.manifest.json',import.meta.url));
const reference='c7703d85c8b8edf27f45dfed1a19f73b3e5096c563f5fbb3187b85d6a324281e';
const binding={protocol:'mily.plan-change.draft.v1',project_key:'vite-ai',environment:'test',
  installation_id:'vite-ai-test-e034',base_plan_revision:'f1fff87d1df219d52e7bb71dacae6798d2b1034ed4e104611bef36d2486a9d1a'};
const maxSeries=8,maxDailyPoints=2000,limit=PROPOSAL_BYTES+4096;
function demand(condition,code){if(!condition)throw Error(code);}

function forecast(next) {
  const baseline=review(base);
  demand(baseline.report.sha256===reference,'reference_mismatch');
  const diff=compare(baseline,next);
  const {manifest,report:{revision,sha256,series,dailyPoints}}=next;
  const blockers=[];
  if(series>maxSeries)blockers.push('series_limit');
  if(dailyPoints>maxDailyPoints)blockers.push('daily_points_limit');
  if(sha256!==reference)blockers.push('fixed_manifest_only');
  const resources=new Map(manifest.resources.map(r=>[r.key,r]));
  const definitions=manifest.definitions.map((d,i)=>{
    const {combinations,dailyPoints}=next.report.definitions[i];
    const allowed=baseline.manifest.definitions.find(p=>p.resource===d.resource&&
      p.template===d.template&&p.source_alias===d.source_alias);
    const min=allowed?.interval_seconds??null;
    const action=diff.added.includes(d.id)?'add':diff.changed.includes(d.id)?'change':'retain';
    return {id:d.id,version:d.version,action,resource:d.resource,template:d.template,
      source_alias:d.source_alias,applies_when:resources.get(d.resource).applies_when,
      interval_seconds:d.interval_seconds,minimum_seconds:min,evidence_ttl_seconds:Math.max(180,3*d.interval_seconds),
      binding:!allowed?'approval_required':d.interval_seconds<min?'too_frequent':'reference_match',
      series:combinations,dailyPoints};
  });
  return {protocol:'mily.forecast.v1',project_key:manifest.project_key,environment:binding.environment,
    reference_sha256:reference,manifest_sha256:sha256,revision,diff,definitions,
    retired:baseline.manifest.definitions.filter(d=>diff.removed.includes(d.id)).map(d=>({
      id:d.id,version:d.version,resource:d.resource,action:'retire'})),
    series,maxSeries,remainingSeries:maxSeries-series,dailyPoints,maxDailyPoints,remainingPoints:maxDailyPoints-dailyPoints,
    blockers,decision:blockers.length?'review_required':'matches_reference',
    offline:true,authenticity:'not_checked',grant:'unknown',activated:false,reported:false};
}

function inspect(path) {
  const {value:q,sha256}=readJson(path,limit);
  demand(exact(q,[...Object.keys(binding),'id','created_ms','proposal'])&&
    Object.entries(binding).every(([k,v])=>q[k]===v),'scope_or_plan_mismatch');
  const age=Date.now()-q.created_ms;
  demand(typeof q.id==='string'&&/^[a-f0-9]{32}$/.test(q.id)&&Number.isSafeInteger(q.created_ms)&&
    age>=-5000&&age<86400000,'invalid_or_expired_request');
  const next=validateProposal(q.proposal);
  demand(next.environment===binding.environment&&next.manifest.project_key===binding.project_key&&
    next.baseSha256===reference,'scope_or_base_mismatch');
  return {proposal:q.proposal,report:{...forecast(next),id:q.id,request_sha256:sha256,
    installation_id:q.installation_id,base_plan_revision:q.base_plan_revision}};
}

function run([mode,...args]) {
  if(mode==='local'&&args.length===1)return forecast(review(args[0]));
  if(mode==='draft'&&args.length===1) {
    const proposal=createProposal(binding.environment,base,args[0]);
    demand(proposal.base_sha256===reference,'reference_mismatch');
    const request={...binding,id:randomBytes(16).toString('hex'),created_ms:Date.now(),proposal};
    demand(Buffer.byteLength(JSON.stringify(request))+1<=limit,'request_too_large');
    return request;
  }
  if(mode==='inspect'&&args.length===1)return inspect(args[0]).report;
  if(mode==='confirm'&&args.length===3) {
    const {proposal,report}=inspect(args[0]);
    demand(isDeepStrictEqual(readJson(args[1],limit).value,report),'reply_mismatch');
    demand(isDeepStrictEqual(createProposal(binding.environment,base,args[2]),proposal),'local_candidate_changed');
    return {...report,correlation:'matched'};
  }
  throw Error('usage');
}
try {console.log(JSON.stringify(run(process.argv.slice(2))));}
catch(error) {
  const code=/^[a-z][a-z0-9_]{0,80}$/.test(error.message)?error.message:'validation_failed';
  console.error(JSON.stringify({offline:true,activated:false,reported:false,error:code}));
  process.exitCode=code==='usage'?2:1;
}
