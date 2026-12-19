// The platform owns both files and one shared ledger. No project-supplied path,
// model, budget, key, destination or instructions can reach the provider.
import {lstatSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {readPrivate} from '../platform/private-file.mjs';
import {CostLedger,USD,operatorSnapshot,costStatus,reservationTerms,withinBudget} from './cost.mjs';
import {DatabaseSync} from 'node:sqlite';
import {budgetRelay} from '../platform/notifications.mjs';
import {openaiAnalysis} from './openai.mjs';

const digest=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
export function ledgerPath(directory) {
  const s=lstatSync(directory);
  if(!s.isDirectory()||s.uid!==process.getuid()||s.mode&0o077||realpathSync(directory)!==directory)
    throw Error('unsafe_analysis_directory');
  const ledger=join(directory,'cost.sqlite');
  // A missing ledger on a restored machine MUST NOT silently reset the month.
  const dbFile=lstatSync(ledger);
  if(!dbFile.isFile()||dbFile.nlink!==1||dbFile.uid!==process.getuid()||dbFile.mode&0o077||!dbFile.size)
    throw Error('unprovisioned_ledger');
  return ledger;
}

// This operator check cannot create a missing ledger, consume a warning or read a key.
export function readOperatorBudget(directory,now=Date.now()) {
  const db=new DatabaseSync(ledgerPath(directory),{readOnly:true});
  try {return operatorSnapshot(db,now);} finally {db.close();}
}

// A one-call test configuration can be checked before a key exists. No
// authorization is granted, no budget is reserved and no usage is inferred.
export function checkTrialPolicy(directory,now=Date.now()) {
  const file=ledgerPath(directory);
  return inspectTrialBudget(file,readPrivate(join(directory,'policy.json')),now);
}

export function inspectTrialBudget(file,policy,now) {
  const terms=reservationTerms(policy);
  const issues=[];
  const code=value=>typeof value==='string' && /^[a-z][a-z0-9_-]{0,63}$/.test(value);
  const scope=policy.scopes?.[0];
  if(!Array.isArray(policy.scopes)||policy.scopes.length!==1||scope?.environment!=='test'||
    !code(scope.businessId)||!code(scope.installationId)||!Array.isArray(scope.resources)||
    !scope.resources.length||scope.resources.length>128||!scope.resources.every(code)||
    new Set(scope.resources).size!==scope.resources.length) issues.push('single_test_scope_required');
  if(typeof policy.enabled!=='boolean') issues.push('invalid_switch');
  if(terms.validUntil<=now) issues.push('policy_expired');
  if(terms.dailyCalls!==1) issues.push('one_call_required');
  if(!Number.isSafeInteger(policy.dailyLimitNanoUsd)) issues.push('daily_cap_required');
  const db=new DatabaseSync(file,{readOnly:true});
  try {
    db.exec('BEGIN');
    const status=costStatus(db,now);
    const day=new Date(now).toISOString().slice(0,10);
    if(db.prepare('SELECT 1 FROM analysis_cost WHERE day>?').get(day)) issues.push('clock_regression');
    if(status.pending) issues.push('unsettled_charge');
    if(!withinBudget(status,terms)) issues.push('budget_exhausted');
    return {mode:'read_only',policyCheck:issues.length?'hold':'matched',issues,
      switchEnabled:policy.enabled===true,modelAccess:'not_checked',authorization:'not_checked',
      externalRequests:0,month:status.month,maxReservationNanoUsd:terms.max,
      remainingNanoUsd:status.remainingNanoUsd,warningActive:status.warningActive,
      monthlyWarningUsd:status.warningThresholdNanoUsd/USD,monthlyLimitUsd:status.limitNanoUsd/USD};
  } finally {db.close();}
}

function logWarning({month,thresholdNanoUsd,limitNanoUsd}) {
  process.emitWarning(`OpenAI ${month} UTC 月度预警，已结算费用达到 ${thresholdNanoUsd/USD} 美元，月上限 ${limitNanoUsd/USD} 美元。`,
    {code:'MILY_OPENAI_MONTHLY_WARNING'});
}

export function platformAnalysis(registry,directory,{
  transport,clock=Date.now,onBudgetWarning=logWarning,budgetChannels
}={}) {
  const config=()=>readPrivate(join(directory,'policy.json'));
  const send=budgetChannels?budgetRelay(budgetChannels):null;
  let closed=false;
  const dispatch=()=>{
    if(!closed&&send) costs.flushWarning(send,clock()).catch(()=>{
      if(!closed) process.emitWarning('OpenAI 费用预警投递状态待核对。',{code:'MILY_BUDGET_DELIVERY'});
    });
  };
  const costs=new CostLedger(ledgerPath(directory),{existing:true,clock,onWarning:event=>{
    if(send) queueMicrotask(dispatch);
    onBudgetWarning(event);
  }});
  // Dispatch is opt-in and independent of ranking. Reclaim interrupted deliveries on restart.
  const timer=send?setInterval(dispatch,60000).unref():null;
  if(send) dispatch();
  return {
    close:()=>{closed=true;clearInterval(timer);costs.close();},
    operatorStatus:()=>({...costs.status(clock()),budgetChannelsConfigured:!!send}),
    session(token,authorized=()=>true) {
      try {
        const policy=config();
        if(policy.enabled!==true) throw Error('disabled');
        const scope=policy.scopes.find(scope=>registry.permitsAnalysis(token,scope));
        if(!scope) throw Error('unauthorized');
        const version=digest(policy);
        const key=()=>readPrivate(join(directory,'openai.json')).apiKey;
        const permitted=()=>authorized()===true&&digest(config())===version&&
          /^sk-[a-zA-Z0-9_-]{20,512}$/.test(key());
        return openaiAnalysis({registry,token,ledger:costs,policy,scope,permitted,transport,clock,
          key});
      } catch {return async()=>({status:'local_only',reason:'disabled_or_denied'});}
    }
  };
}
