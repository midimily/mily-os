import { realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { root, validatePlan } from './foundation.mjs';

// Fix the expected inventory independently of the editable progress register.
const ids = (prefix, n) => Array.from({ length: n }, (_, i) => prefix + '-' + String(i + 1).padStart(2, '0'));
const tasks = [8, 3, 2, 3, 2, 2, 2].flatMap((n, i) => ids('P' + i, n));
const versions = ['platform', 'standard', 'reporter'];
const goals = ids('G', 7);
const checks = ['productionReadback', 'lowImpact', 'compatibilityRollback', 'platformAI', 'aiDisabled'];
const roles = ['mily-os', 'vite-ai'];
const checkFields = ['status', 'versions', 'evidence'];
const confirmationFields = [...checkFields, 'role', 'reviewer', 'confirmedAt'];

// Only check the presence of shared reports. Their accuracy, redaction and
// approval must still be reviewed by the two owners.
export function reportExists(path, base = root) {
  if (typeof path !== 'string' || !path.startsWith('docs/acceptance/') ||
      path.includes('\\') || path.split('/').some(part => !part || part.startsWith('.')) ||
      path.toLowerCase().endsWith('/evidence_template.md')) return false;
  try {
    const file = resolve(realpathSync(base), path);
    if (realpathSync(file) !== file) return false;
    const info = statSync(file);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

const validVersion = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._+:-]{0,127}$/.test(value)
  && !/^(unknown|latest|pending|tbd|null|none|not_run)$/i.test(value);

function validTime(value, now) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return false;
  const ms = Date.parse(value);
  const normalized = value.includes('.') ? value : value.slice(0, -1) + '.000Z';
  return ms <= now && new Date(ms).toISOString() === normalized;
}

export function betaReadiness(plan, handoff, { exists = reportExists, now = Date.now() } = {}) {
  const hasReports = row => Array.isArray(row?.evidence) && row.evidence.length > 0 &&
    row.evidence.every(path => exists(path));
  const summary = (expected, rows) => {
    const pending = expected.filter(id => !rows.some(row =>
      row.id === id && row.status === 'passed' && hasReports(row)));
    return { total: expected.length, pending };
  };
  const taskRows = plan.phases.flatMap(p => p.tasks);
  const gates = {
    tasks: summary(tasks, taskRows),
    acceptance: summary(ids('AC', 14), plan.acceptance),
    supplemental: summary(ids('V', 8), plan.supplemental)
  };
  // A referenced experiment can cover only part of the exit criteria. Count
  // it separately from both a missing report and a formally passed task.
  const pendingEvidence = { partial: [], unregistered: [], invalid: [] };
  for (const id of gates.tasks.pending) {
    const row = taskRows.find(task => task.id === id);
    if (!row?.evidence?.length) pendingEvidence.unregistered.push(id);
    else if (!hasReports(row)) pendingEvidence.invalid.push(id);
    else pendingEvidence.partial.push(id);
  }
  const validPlan = taskRows.length === tasks.length && validatePlan(plan, path => exists(path)).length === 0;
  const validScope = handoff?.format === 1 && handoff.businessId === 'vite-ai' && handoff.environment === 'production';
  const missingVersions = versions.filter(key => !validVersion(handoff?.versions?.[key]));
  function verify(row, role) {
    if (!row) return 'missing';
    // Only the top-level register selects the production scope. A review
    // containing a conflicting scope or another version key is ambiguous.
    const fields = role ? confirmationFields : checkFields;
    if (Object.keys(row).some(key => !fields.includes(key)) ||
        Object.keys(row.versions ?? {}).some(key => !versions.includes(key))) return 'unexpected_field';
    if (row.status !== (role ? 'confirmed' : 'passed')) return 'not_passed';
    if (missingVersions.length || versions.some(key => row.versions?.[key] !== handoff.versions[key])) {
      return 'version_mismatch';
    }
    if (role && (row.role !== role || typeof row.reviewer !== 'string' || !row.reviewer.trim() ||
        !validTime(row.confirmedAt, now))) return 'invalid_confirmation';
    return hasReports(row) ? 'complete' : 'missing_report';
  }
  const goalResults = Object.fromEntries(goals.map(key => [key, verify(handoff?.goals?.[key])]));
  const results = Object.fromEntries(checks.map(key => [key, verify(handoff?.checks?.[key])]));
  const confirmations = Object.fromEntries(roles.map(role => [role, verify(handoff?.confirmations?.[role], role)]));
  const materialsComplete = validPlan && validScope && !missingVersions.length &&
    Object.values(gates).every(section => !section.pending.length) &&
    [goalResults, results, confirmations].every(section => Object.values(section).every(status => status === 'complete'));
  // Do not echo config values, report locations or signer information.
  return { mode: 'materials_only', manualReviewRequired: true, materialsComplete,
    validPlan, validScope, missingVersions, gates, pendingEvidence, goals: goalResults, checks: results, confirmations };
}
