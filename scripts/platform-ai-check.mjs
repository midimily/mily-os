import {resolve} from 'node:path';
import {checkTrialPolicy} from '../p0/analysis/platform.mjs';

if(process.argv.length!==3) throw Error('Usage: pnpm platform:ai-check PRIVATE_ANALYSIS_DIRECTORY');
try {
  const report=checkTrialPolicy(resolve(process.argv[2]));
  console.log(JSON.stringify(report));
  if(report.policyCheck!=='matched') process.exitCode=2;
} catch {
  console.error('无法核对试用配置。请检查私有目录、策略格式、价格有效性和已有费用账本。');
  process.exitCode=2;
}
