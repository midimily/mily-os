import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { root, readJson } from '../scripts/lib/foundation.mjs';
import { betaReadiness, reportExists } from '../scripts/lib/beta-readiness.mjs';

// All invented rows and reports belong to this throwaway fixture, never to
// the real progress register, release directory, or production installation.
function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'mily-beta-fixture-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(join(base, 'docs/acceptance'), { recursive: true });
  const evidence = ['docs/acceptance/synthetic.md'];
  writeFileSync(join(base, evidence[0]), 'Synthetic fixture for materials checks only.');
  const plan = readJson('config/phase-gates.json');
  for (const row of [...plan.phases.flatMap(p => p.tasks), ...plan.acceptance, ...plan.supplemental]) {
    Object.assign(row, { status: 'passed', evidence });
  }
  const handoff = readJson('config/beta-handoff.json');
  handoff.versions = { platform: 'fixture-1', standard: '1.1.0', reporter: 'fixture-2' };
  for (const section of [handoff.goals, handoff.checks]) {
    for (const key of Object.keys(section)) {
      section[key] = { status: 'passed', versions: { ...handoff.versions }, evidence };
    }
  }
  for (const role of Object.keys(handoff.confirmations)) {
    handoff.confirmations[role] = {
      role, status: 'confirmed', reviewer: 'fixture-owner', confirmedAt: '2026-05-01T05:00:00Z',
      versions: { ...handoff.versions }, evidence
    };
  }
  const inspect = () => betaReadiness(plan, handoff, {
    exists: path => reportExists(path, base), now: Date.parse('2026-05-02T00:00:00Z')
  });
  return { base, plan, handoff, inspect };
}

test('beta report checks all phase tasks, AC and V cases without granting approval', t => {
  const { plan, inspect } = fixture(t);
  const report = inspect();
  assert.equal(report.materialsComplete, true);
  assert.equal(report.manualReviewRequired, true);
  assert.doesNotMatch(JSON.stringify(report), /fixture-owner|synthetic.md|fixture-1/);
  plan.phases[6].tasks.pop();
  plan.acceptance[8].evidence = [];
  plan.supplemental[5].status = 'not_run';
  const pending = inspect();
  assert.equal(pending.materialsComplete, false);
  assert.deepEqual(pending.gates.tasks, { total: 22, pending: ['P6-02'] });
  assert.deepEqual(pending.gates.acceptance, { total: 14, pending: ['AC-09'] });
  assert.deepEqual(pending.gates.supplemental, { total: 8, pending: ['V-06'] });
});

test('beta report requires seven goals on the same release even when tasks and both confirmations are present', t => {
  const {handoff, inspect} = fixture(t);
  assert.equal(Object.keys(inspect().goals).length, 7);
  delete handoff.goals['G-06'];
  handoff.goals['G-07'].versions.reporter = 'previous';
  const report = inspect();
  assert.equal(report.goals['G-06'], 'missing');
  assert.equal(report.goals['G-07'], 'version_mismatch');
  assert.equal(report.materialsComplete, false);
});

test('pending references distinguish partial work from absent and broken reports without granting credit', t => {
  const { plan, inspect } = fixture(t);
  const [partial, absent, broken] = plan.phases[6].tasks.concat(plan.phases[5].tasks);
  partial.status = 'in_progress';
  absent.status = 'not_started';
  absent.evidence = [];
  broken.evidence = ['docs/acceptance/private-missing.md'];
  const report = inspect();
  assert.deepEqual(report.pendingEvidence, { partial: ['P6-01'], unregistered: ['P6-02'], invalid: ['P5-01'] });
  assert.deepEqual(report.gates.tasks.pending, ['P5-01', 'P6-01', 'P6-02']);
  assert.equal(report.materialsComplete, false);
  assert.doesNotMatch(JSON.stringify(report), /private-missing|synthetic\.md/);
});

test('beta report blocks a different scope, unpinned releases, and checks or reviews for older versions', t => {
  const { handoff, inspect } = fixture(t);
  for (const [key, other] of [['businessId', 'other'], ['environment', 'test']]) {
    const saved = handoff[key];
    handoff[key] = other;
    assert.equal(inspect().materialsComplete, false);
    handoff[key] = saved;
  }
  handoff.checks.productionReadback.environment = 'test';
  assert.equal(inspect().checks.productionReadback, 'unexpected_field');
  delete handoff.checks.productionReadback.environment;
  for (const key of ['platform', 'standard', 'reporter']) {
    const saved = handoff.versions[key];
    handoff.versions[key] = 'latest';
    assert.deepEqual(inspect().missingVersions, [key]);
    handoff.versions[key] = 'new-release';
    const report = inspect();
    assert.equal(report.materialsComplete, false);
    assert.equal(report.checks.productionReadback, 'version_mismatch');
    assert.equal(report.confirmations['mily-os'], 'version_mismatch');
    handoff.versions[key] = saved;
  }
});

test('beta report requires both roles, confirmed dates and all five evidence groups', t => {
  const { handoff, inspect } = fixture(t);
  for (const key of ['productionReadback', 'lowImpact', 'compatibilityRollback', 'platformAI', 'aiDisabled']) {
    const row = handoff.checks[key];
    handoff.checks[key] = null;
    assert.equal(inspect().materialsComplete, false);
    handoff.checks[key] = { ...row, status: 'failed' };
    assert.equal(inspect().checks[key], 'not_passed');
    handoff.checks[key] = row;
  }
  const row = handoff.confirmations['vite-ai'];
  for (const invalid of [null, handoff.confirmations['mily-os'], { ...row, reviewer: ' ' },
    { ...row, confirmedAt: '2026-02-30T00:00:00Z' }, { ...row, confirmedAt: '2026-06-01T00:00:00Z' },
    { ...row, evidence: ['docs/acceptance/missing.md'] }]) {
    handoff.confirmations['vite-ai'] = invalid;
    assert.equal(inspect().materialsComplete, false);
  }
});

test('beta evidence must be a nonempty shared report, never a template, directory or symlink', t => {
  const { base, handoff, inspect } = fixture(t);
  const folder = join(base, 'docs/acceptance');
  writeFileSync(join(folder, 'EVIDENCE_TEMPLATE.md'), 'Template');
  writeFileSync(join(folder, 'empty.md'), '');
  mkdirSync(join(folder, 'reports'));
  symlinkSync('synthetic.md', join(folder, 'shortcut.md'));
  for (const name of ['reports', 'empty.md', 'EVIDENCE_TEMPLATE.md', 'shortcut.md', '../acceptance/synthetic.md']) {
    handoff.checks.productionReadback.evidence = ['docs/acceptance/' + name];
    assert.equal(inspect().checks.productionReadback, 'missing_report');
  }
});

test('beta CLI reports actual material gaps and has no state-changing command', () => {
  const run = (...args) => spawnSync(process.execPath, ['scripts/beta-readiness.mjs', ...args], {
    cwd: root, encoding: 'utf8'
  });
  const expected = betaReadiness(readJson('config/phase-gates.json'), readJson('config/beta-handoff.json'));
  for (const strict of [false, true]) {
    const result = strict ? run('--strict') : run();
    assert.equal(result.status, strict && !expected.materialsComplete ? 2 : 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), expected);
  }
  assert.equal(run('--approve').status, 1);
});
