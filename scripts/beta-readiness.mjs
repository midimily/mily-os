import { readJson } from './lib/foundation.mjs';
import { betaReadiness } from './lib/beta-readiness.mjs';

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--strict')) {
  console.error(JSON.stringify({ error: 'usage', command: 'pnpm beta:readiness [--strict]' }));
  process.exitCode = 1;
} else {
  try {
    const report = betaReadiness(readJson('config/phase-gates.json'), readJson('config/beta-handoff.json'));
    console.log(JSON.stringify(report, null, 2));
    if (args.includes('--strict') && !report.materialsComplete) process.exitCode = 2;
  } catch {
    console.error(JSON.stringify({ error: 'invalid_plan_or_handoff' }));
    process.exitCode = 1;
  }
}
