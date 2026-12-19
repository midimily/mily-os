// Only the operator's isolated one-shot process supplies stdin for send-once.
// No automatic retry, server, timer, app registry or persistent API key.
import {getuid,env} from 'node:process';
import {readFileSync,openSync,closeSync} from 'node:fs';
import {CostLedger} from '../../p0/analysis/cost.mjs';
import {readOperatorBudget} from '../../p0/analysis/platform.mjs';
import {prepareTrial,reviewTrial,runTrial,trialReceipt} from '../../p0/analysis/trial.mjs';

const dir='/var/lib/mily-analysis';
process.umask(0o077);
const [action,...args]=process.argv.slice(2);
function ensure(ok){if(!ok) throw Error('entry_refused');}
async function main(){
  ensure(process.platform==='linux'&&getuid()!==0&&env.USER==='mily-analysis');
  if(action==='initialize-new-ledger'&&args.length===0) {
    const file=dir+'/cost.sqlite';
    // Only a dedicated, fresh state directory provisioned by the operator.
    closeSync(openSync(file,'wx',0o600));
    new CostLedger(file).close();
    return readOperatorBudget(dir);
  }
  if(action==='budget'&&!args.length) return readOperatorBudget(dir);
  if(action==='prepare'&&args.length===4) {
    const [model,...numbers]=args;
    ensure(numbers.every(n=>/^[1-9][0-9]{0,9}$/.test(n)));
    const [inputRate,outputRate,dailyLimitNanoUsd]=numbers.map(Number);
    return prepareTrial(dir,{model,inputRate,outputRate,dailyLimitNanoUsd});
  }
  if(action==='review'&&args.length===1) return reviewTrial(dir,args[0]);
  if(action==='receipt'&&args.length===1) return trialReceipt(dir,args[0]);
  if(action==='send-once'&&args.length===2) {
    ensure(!process.stdin.isTTY&&env.INVOCATION_ID&&process.execPath==='/opt/mily-e041a/bin/node');
    const result=await runTrial(dir,args[0],args[1],{
      readKey:()=>readFileSync(0,'utf8').trim(),transport:fetch});
    if(result.status!=='ranked') process.exitCode=2;
    return result;
  }
  throw Error('unknown_action');
}
try {console.log(JSON.stringify(await main()));}
catch {
  console.error('Trial stopped. Check the ledger and trial receipt before any further action.');
  process.exitCode=2;
}
