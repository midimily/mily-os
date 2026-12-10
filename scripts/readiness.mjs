import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { root, readJson, validatePlan, evidenceExists, missingInputs } from './lib/foundation.mjs';

const args = process.argv.slice(2);
if (args.some(a => a !== '--strict')) throw new Error('Usage: pnpm readiness [--strict]');
const plan = readJson('config/phase-gates.json');
const errors = validatePlan(plan, evidenceExists);
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
const template = readJson('config/inputs.example.json');
const local = existsSync(resolve(root, '.local/inputs.json')) ? readJson('.local/inputs.json') : template;
const missing = missingInputs(template, local);
console.log('工程基础检查与阶段退出验证是两件事。以下状态来自任务清单，不是生产验证结论。');
for (const phase of plan.phases) {
  const passed = phase.tasks.filter(t => t.status === 'passed').length;
  console.log(`${phase.id} ${phase.title}: ${passed}/${phase.tasks.length} 有证据的任务标记为通过`);
  for (const task of phase.tasks.filter(t => t.status !== 'not_started' && t.status !== 'passed')) console.log(`  ${task.id}: ${task.status} — ${task.title}`);
}
console.log('\n待补输入（不输出实际输入值）：');
for (const field of missing) console.log(`- ${field.requiredBy} / ${field.id}: ${field.description}`);
const p0Passed = plan.phases[0].tasks.every(t => t.status === 'passed');
const p0InputsMissing = missing.some(f => f.requiredBy === 'P0');
console.log(`\nP0退出: ${p0Passed && !p0InputsMissing ? '材料齐备，仍需人工评审' : '未通过／尚未验证'}`);
console.log('P0 编码与剩余验证：docs/p0/README.md；环境输入：docs/foundation/README.md。');
if (args.includes('--strict') && (!p0Passed || p0InputsMissing)) process.exitCode = 2;
