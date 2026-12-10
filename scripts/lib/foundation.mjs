import { readFileSync, existsSync } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const readJson = path => JSON.parse(readFileSync(resolve(root, path), 'utf8'));

export const validatePlan = (plan, evidenceExists = () => false) => {
  const errors = [];
  const phases = plan.phases ?? [];
  const expectedIds = Array.from({ length: 7 }, (_, i) => `P${i}`);
  if (JSON.stringify(phases.map(p => p.id)) !== JSON.stringify(expectedIds)) errors.push('Phases must be P0 through P6 in order');
  const allTasks = new Set();
  for (const [index, phase] of phases.entries()) {
    if (!Array.isArray(phase.tasks) || !phase.tasks.length) { errors.push(`${phase.id}: no tasks`); continue; }
    for (const dependency of phase.dependsOn ?? []) {
      if (!phases.slice(0, index).some(p => p.id === dependency)) errors.push(`${phase.id}: invalid/cyclic dependency ${dependency}`);
    }
    for (const task of phase.tasks) {
      if (allTasks.has(task.id) || !new RegExp(`^${phase.id}-[0-9]{2}$`).test(task.id)) errors.push(`Invalid/duplicate task ${task.id}`);
      allTasks.add(task.id);
      if (!['not_started','in_progress','blocked','passed','failed'].includes(task.status)) errors.push(`${task.id}: invalid status`);
      if (!task.title || !task.scope || !task.exitCriteria) errors.push(`${task.id}: missing scope or exit criteria`);
      if (!Array.isArray(task.evidence)) { errors.push(`${task.id}: evidence must be an array`); continue; }
      if (task.status === 'passed' && (!task.evidence.length || !task.evidence.every(evidenceExists))) errors.push(`${task.id}: passed without existing evidence`);
    }
    if (phase.tasks.every(t => t.status === 'passed')) {
      for (const dep of phase.dependsOn ?? []) {
        if (!phases.find(p => p.id === dep)?.tasks.every(t => t.status === 'passed')) errors.push(`${phase.id}: exit dependency ${dep} incomplete`);
      }
    }
  }
  for (const [key, prefix, count] of [['acceptance','AC',14],['supplemental','V',8]]) {
    const cases = plan[key] ?? [];
    if (JSON.stringify(cases.map(c => c.id)) !== JSON.stringify(Array.from({length:count},(_,i)=>`${prefix}-${String(i+1).padStart(2,'0')}`))) errors.push(`${key}: incomplete cases`);
    for (const entry of cases) {
      if (!['not_run','passed','failed'].includes(entry.status)) errors.push(`${entry.id}: invalid status`);
      if (!Array.isArray(entry.evidence) || (entry.status === 'passed' && (!entry.evidence.length || !entry.evidence.every(evidenceExists)))) errors.push(`${entry.id}: invalid evidence`);
    }
  }
  if (phases.find(p => p.id === 'P6')?.tasks.every(t => t.status === 'passed')
      && [...(plan.acceptance ?? []), ...(plan.supplemental ?? [])].some(c => c.status !== 'passed')) errors.push('P6: acceptance incomplete');
  return errors;
};

export const evidenceExists = path => {
  if (typeof path !== 'string' || !path || isAbsolute(path)) return false;
  const rel = relative(root, resolve(root, path));
  return !rel.startsWith('..') && existsSync(resolve(root, path));
};

export const missingInputs = (template, supplied) => template.inputs.filter(field => {
  const value = supplied.inputs?.find(input => input.id === field.id)?.value;
  if (field.type === 'number') return typeof value !== 'number' || !Number.isFinite(value) || value <= 0;
  return typeof value !== 'string' || value.trim().length === 0;
});
