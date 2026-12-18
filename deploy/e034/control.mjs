import {readFileSync} from 'node:fs';
import {permit,stage} from './provision.mjs';
import {processPlan} from './change.mjs';
import {parseJson} from '../../tools/monitoring-kit/input.mjs';
const [op,path]=process.argv.slice(2);
process.umask(0o077);
try{
  if(['review-test','validate-change','approve-test'].includes(op)){
    const bytes=readFileSync(0);
    if(bytes.length>135168)throw Error('oversize');
    console.log(JSON.stringify(processPlan(path,MILY_OPERATOR_PUBLIC_KEY,parseJson(bytes),op)));
  }else{
    const raw=op==='disable-test'?null:permit(readFileSync(0),MILY_OPERATOR_PUBLIC_KEY);
    const result=op==='validate'?{ok:true}:stage(path,raw,MILY_OPERATOR_PUBLIC_KEY,MILY_TEST_PROPOSAL,op);
    console.log(JSON.stringify(result));
  }
} catch(error) {
  const safe=['missing_registry','base_conflict','request_expired','request_already_decided','stale_review',
    'renew_before_change','revision_conflict','change_capacity','grant_mismatch','invalid_grant','policy_mismatch',
    'source_not_approved','source_too_frequent','scope_mismatch','quota_exceeded','clock_regression'];
  console.error('Test authorization rejected.',safe.includes(error.message)?error.message:'Check signature, clock, plan, operation and current grant.');
  process.exitCode=1;
}
