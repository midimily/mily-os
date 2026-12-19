// Local E037 contract check only. No credentials, requests, activation or reports.
import {isDeepStrictEqual} from 'node:util';
import {fileURLToPath} from 'node:url';
import {readJson} from '../../../tools/monitoring-kit/input.mjs';
import {createProposal} from '../../../tools/monitoring-kit/exchange.mjs';
import {scope, check, hash, MAX_REQUEST, validateDraft} from '../../../tools/monitoring-kit/plan.mjs';

const base=fileURLToPath(new URL('../../../docs/integration/examples/vite-ai.manifest.json',import.meta.url));
const [manifest,plan,draft,...extra]=process.argv.slice(2);
try {
  check(manifest&&plan&&!extra.length,'invalid_arguments');
  const proposal=createProposal('test',base,manifest);
  // Exercise the same source permissions and quotas as B in memory. Never export a mock request.
  const request=draft?readJson(draft,MAX_REQUEST).value:{
    protocol:'mily.plan-change.draft.v1',...scope,base_plan_revision:plan,
    created_ms:Date.now(),id:'0'.repeat(32),proposal
  };
  const {next,renew,plan:proposedPlan}=validateDraft(request);
  check(!renew&&request.base_plan_revision===plan&&isDeepStrictEqual(request.proposal,proposal),'different_candidate');
  const counts=Object.fromEntries(next.manifest.definitions.map(d=>[d.id,Math.ceil(86400/d.interval_seconds)]));
  const {series,dailyPoints}=next.report;
  check(next.manifest.revision==='1.2.0'&&series===4&&dailyPoints===1968,'unexpected_plan');
  console.log(JSON.stringify({scope,base:next.baseSha256,target:next.sha256,counts,series,dailyPoints,
    remainingPoints:2000-dailyPoints,...(draft?{requestDigest:hash(request),proposedPlan,expiresAt:request.created_ms+86400000}:{})}));
} catch {
  console.error('E044 清单或申请与指定的测试基线、样例、时效及来源限制不符。');
  process.exitCode=1;
}
