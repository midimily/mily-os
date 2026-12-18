// Operator-only local projection. Never opens the model key, producer config or network.
import {resolve} from 'node:path';
import {readOperatorBudget} from '../p0/analysis/platform.mjs';
import {USD} from '../p0/analysis/cost.mjs';

if(process.argv.length!==3) throw Error('Usage: pnpm platform:budget PRIVATE_ANALYSIS_DIRECTORY');
const usd=n=>(n/USD).toFixed(9).replace(/0{1,7}$/,'');
try {
  const s=readOperatorBudget(resolve(process.argv[2]));
  const state=s.settledNanoUsd>=s.limitNanoUsd?'达到上限':s.warningActive?'已达预警线':'未达预警线';
  console.log(`OpenAI · ${s.month} UTC · ${state}`);
  console.log(`平台已结算 $${usd(s.settledNanoUsd)}　当月预留 $${usd(s.reservedNanoUsd)}　可用 $${usd(s.remainingNanoUsd)}`);
  console.log(`预警 $${usd(s.warningThresholdNanoUsd)}　月上限 $${usd(s.limitNanoUsd)}`);
  if(s.warningActive) {
    const d=s.warningDelivery;
    const receipt=d?.state==='accepted'?(d.channel==='primary'?'主渠道已确认':'备用渠道已确认'):
      d?.state==='unconfirmed'?'投递未确认':d?.state==='pending'?'已记录，尚无渠道回执':'尚无预警记录';
    console.log(`费用预警 · ${receipt}`);
  }
  if(s.pending) console.log('有待核销请求，暂停新调用。');
} catch {
  console.error('无法核验平台费用账本，请核对私有目录、权限及账本状态。');
  process.exitCode=2;
}
