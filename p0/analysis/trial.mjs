// Operator-only fixed synthetic case. No application database, project-supplied
// fields, arbitrary prompt or tenant token can be passed to the adapter.
import {createHash,randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {isDeepStrictEqual as same} from 'node:util';
import {join} from 'node:path';
import {writeFileSync} from 'node:fs';
import {readPrivate} from '../platform/private-file.mjs';
import {openaiAnalysis} from './openai.mjs';
import {CostLedger,reservationTerms,USD} from './cost.mjs';
import {inspectTrialBudget,ledgerPath} from './platform.mjs';

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const scope={businessId:'mily-platform',environment:'test',installationId:'synthetic-probe',resources:['trial']};
const codes=['failed_outcomes','unknown_outcomes','backlog'];
const minutes=15;
const nonce=()=>randomBytes(16).toString('hex');
function check(ok) {if(!ok) throw Error('trial_refused');}
function build({model,inputRate,outputRate,dailyLimitNanoUsd,issuedAt,trialId}) {
  check(Number.isSafeInteger(issuedAt)&&issuedAt>0&&typeof trialId==='string'&&/^[a-f0-9]{32}$/.test(trialId));
  // Never allow a single approval to span more than one UTC day.
  const validUntil=Math.min(issuedAt+minutes*60000,(Math.floor(issuedAt/86400000)+1)*86400000);
  const policy={enabled:false,model,inputRate,outputRate,inputCeiling:8192,dailyCalls:1,dailyLimitNanoUsd,
    validUntil,scopes:[structuredClone(scope)]};
  const {max}=reservationTerms(policy);
  check(Number.isSafeInteger(dailyLimitNanoUsd)&&dailyLimitNanoUsd<=USD&&dailyLimitNanoUsd>=max);
  return {format:1,trialId,issuedAt,policy};
}
function review(file,plan,now) {
  check(same(plan,build({...plan.policy,issuedAt:plan.issuedAt,trialId:plan.trialId})));
  check(now>=plan.issuedAt&&now<plan.policy.validUntil);
  const budget=inspectTrialBudget(file,plan.policy,now);
  check(budget.policyCheck==='matched');
  return {mode:'review_only',trialId:plan.trialId,digest:digest(plan),model:plan.policy.model,
    validUntil:plan.policy.validUntil,inputRate:plan.policy.inputRate,outputRate:plan.policy.outputRate,
    dailyLimitNanoUsd:plan.policy.dailyLimitNanoUsd,scope:'synthetic_only',budget};
}
const filename=(dir,id)=>{
  check(typeof id==='string'&&/^[a-f0-9]{32}$/.test(id));
  return join(dir,'trial-'+id+'.json');
};

export function prepareTrial(directory,terms,now=Date.now()) {
  const file=ledgerPath(directory);
  const plan=build({...terms,issuedAt:now,trialId:nonce()});
  const report=review(file,plan,now);
  // No enabled switch or secret is ever persisted in the approval.
  writeFileSync(filename(directory,plan.trialId),JSON.stringify(plan),{flag:'wx',mode:0o600});
  return report;
}
export function reviewTrial(directory,id,now=Date.now()) {
  const file=ledgerPath(directory);
  return review(file,readPrivate(filename(directory,id)),now);
}
export function trialReceipt(directory,id) {
  const path=ledgerPath(directory);
  filename(directory,id);
  const db=new DatabaseSync(path,{readOnly:true});
  try {
    const row=db.prepare(`SELECT day,model,input,output,amount,pending FROM analysis_cost WHERE request=?`)
      .get(digest(['mily-trial-v1',id]));
    if(!row) return {trialId:id,state:'not_reserved'};
    return {trialId:id,day:row.day,model:row.model,inputTokens:row.input,outputTokens:row.output,
      amountNanoUsd:row.amount,state:row.pending?'held':row.input===0?'cancelled':'settled'};
  } finally {db.close();}
}

export async function runTrial(directory,id,approval,{readKey,transport,clock=Date.now}={}) {
  check(typeof transport==='function'&&typeof readKey==='function');
  const file=ledgerPath(directory),path=filename(directory,id),plan=readPrivate(path);
  check(plan.trialId===id&&review(file,plan,clock()).digest===approval);
  const policy={...plan.policy,enabled:true},token=Symbol('synthetic-only');
  const allowed=()=>clock()>=plan.issuedAt&&clock()<policy.validUntil&&digest(readPrivate(path))===approval;
  const registry={
    permitsAnalysis:(actor,requested)=>actor===token&&same(scope,requested),
    explain(actor,now) {
      check(actor===token);
      return {mode:'local_rules',scope,planRevision:approval,evaluatedAt:now,coverage:{expected:codes.length},
        findings:codes.map((code,i)=>({code,quality:'fresh',check:i+1,observedAt:plan.issuedAt,
          expiresAt:policy.validUntil,evidenceId:digest([id,code])}))};
    }
  };
  const secret=await readKey();
  check(typeof secret==='string'&&/^sk-[a-zA-Z0-9_-]{20,512}$/.test(secret)&&allowed());
  const cost=new CostLedger(file,{existing:true,clock});
  const request=digest(['mily-trial-v1',id]);
  let dispatched=false,httpStatus=null;
  try {
    // Use the shared transaction and a durable request identity even if the
    // operator regenerates the file with different timestamps or prices.
    const ledger={budget(scopeId,terms) {
      const shared=cost.budget(scopeId,terms);
      return {reserve:(_,now)=>shared.reserve(request,now),settle:(_,usage)=>shared.settle(request,usage)};
    }};
    const run=openaiAnalysis({registry,token,scope,policy,ledger,clock,key:()=>secret,permitted:allowed,
      transport:async(url,options)=>{
        check(!dispatched&&allowed());
        dispatched=true;
        const response=await transport(url,options);
        if(Number.isInteger(response?.status)&&response.status>=100&&response.status<=599)
          httpStatus=response.status;
        return response;
      }});
    const result=await run();
    const receipt=trialReceipt(directory,id);
    return {mode:'synthetic_only',dispatched,httpStatus,receipt,warningActive:cost.status(clock()).warningActive,
      ...(result.status==='ranked' ? {status:'ranked',priority:result.priority.map(item=>item.code)} :
        {status:'local_only',reason:result.reason}),productionHealth:'unknown'};
  } finally {cost.close();}
}
