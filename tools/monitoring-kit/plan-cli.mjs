import {isDeepStrictEqual} from 'node:util';
import {readJson} from './input.mjs';
import {matchReceipt} from './exchange.mjs';
import {review} from './review.mjs';
import {check,prepare,validateDraft,MAX_REQUEST,hash} from './plan.mjs';

function run([action,...args]) {
  if(action==='prepare'&&args.length===3)return prepare(...args);
  if(action==='renew'&&args.length===2)return prepare(args[0],null,args[1]);
  if(action==='check'&&args.length===1) {
    const q=readJson(args[0],MAX_REQUEST).value;
    const {next,resources,renew,plan}=validateDraft(q);
    return {action:renew?'renew':'change',request:hash(q),revision:next.manifest.revision,resources,
      manifest_sha256:next.sha256,proposed_plan:plan,series:next.report.series,dailyPoints:next.report.dailyPoints,
      remainingPoints:2000-next.report.dailyPoints,grant:'unknown',offline:true,activated:false};
  }
  if(action==='confirm'&&args.length===3) {
    const q=readJson(args[0],MAX_REQUEST).value;
    const response=readJson(args[1]).value;
    const receipt=response.authenticatedPlan===true&&response.reported===false?response.active:response;
    const {plan,renew,next}=validateDraft(q);
    const local=review(args[2],{includeFixtures:true});
    check(local.report.sha256===next.sha256&&isDeepStrictEqual(local.samples,q.proposal.samples),'candidate_changed');
    // A renewal retains the original plan and its original parent.
    const proposal=renew?{...q.proposal,base_sha256:receipt.base_sha256}:q.proposal;
    const result=matchReceipt(proposal,receipt);
    check(result.state==='active'&&result.plan_revision===plan,'wrong_plan');
    return {...result,offline:true,reported:false};
  }
  throw Error('usage');
}
try {console.log(JSON.stringify(run(process.argv.slice(2))));}
catch(error) {
  const code=/^[a-z][a-z0-9_]{0,80}$/.test(error.message)?error.message:'invalid_request';
  console.error(JSON.stringify({error:code,offline:true,activated:false}));
  process.exitCode=1;
}
