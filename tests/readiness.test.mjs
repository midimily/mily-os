import assert from 'node:assert/strict';
import test from 'node:test';
import { readJson, validatePlan, missingInputs } from '../scripts/lib/foundation.mjs';

const copy = () => structuredClone(readJson('config/phase-gates.json'));
test('planned work is valid planning data, not passed evidence', () => {
  assert.deepEqual(validatePlan(copy()), []);
});
test('missing evidence cannot claim a completed task', () => {
  const plan = copy(); plan.phases[0].tasks[0].status = 'passed';
  assert.match(validatePlan(plan).join('\n'), /without existing evidence/);
  plan.phases[0].tasks[0].evidence = ['missing.json'];
  assert.match(validatePlan(plan).join('\n'), /without existing evidence/);
});
test('later phase cannot finish while dependencies remain unverified', () => {
  const plan = copy();
  for (const task of plan.phases[1].tasks) { task.status = 'passed'; task.evidence = ['reviewed.json']; }
  assert.match(validatePlan(plan, () => true).join('\n'), /dependency P0 incomplete/);
});
test('cyclic dependencies and duplicate tasks are invalid', () => {
  const plan = copy(); plan.phases[0].dependsOn.push('P6');
  plan.phases[1].tasks.push(structuredClone(plan.phases[1].tasks[0]));
  const errors = validatePlan(plan).join('\n');
  assert.match(errors, /cyclic dependency/); assert.match(errors, /duplicate task/);
});
test('blank and invalid inputs remain missing', () => {
  const template = { inputs: [{ id: 'os', type: 'string' }, { id: 'memory', type: 'number' }] };
  assert.equal(missingInputs(template, {inputs:[{id:'os',value:' '},{id:'memory',value:0}]}).length,2);
  assert.equal(missingInputs(template, {inputs:[{id:'os',value:'Linux test'},{id:'memory',value:8}]}).length,0);
});
