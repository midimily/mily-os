import assert from 'node:assert/strict';
import test from 'node:test';
import { assessHealth } from '../dist/monitoring-domain/src/health.js';

const now = 1_000_000;
const check = (overrides = {}) => ({ id: 'api', required: true, critical: true, applicable: true, ttlMs: 90_000, ...overrides });
const observation = (overrides = {}) => ({ checkId: 'api', observedAt: now, receivedAt: now, quality: 'valid', outcome: 'pass', evidenceId: 'e1', ...overrides });

test('no expected checks, no samples and optional-only coverage cannot claim healthy', () => {
  assert.equal(assessHealth([], [], now).status, 'unknown');
  assert.equal(assessHealth([check()], [], now).status, 'unknown');
  assert.equal(assessHealth([check({ required: false })], [observation()], now).status, 'unknown');
});
test('fresh required success is healthy; disabled applicability is explicitly separate', () => {
  assert.equal(assessHealth([check()], [observation()], now).status, 'healthy');
  const result = assessHealth([check({ applicable: false })], [], now);
  assert.equal(result.status, 'unknown');
  assert.equal(result.checks[0].status, 'not_applicable');
});
test('critical failure is unavailable; noncritical failure degrades', () => {
  assert.equal(assessHealth([check()], [observation({ outcome: 'fail' })], now).status, 'unavailable');
  assert.equal(assessHealth([check({ critical: false })], [observation({ outcome: 'fail' })], now).status, 'degraded');
});
test('expired success and expired failure both become unknown at the exact TTL boundary', () => {
  for (const outcome of ['pass', 'fail']) {
    const result = assessHealth([check()], [observation({ outcome, observedAt: now - 90_000 })], now);
    assert.equal(result.status, 'unknown');
    assert.equal(result.checks[0].reason, 'expired');
  }
});
test('retry reception does not extend old observation lifetime', () => {
  assert.equal(assessHealth([check()], [observation({ observedAt: now - 91_000, receivedAt: now })], now).status, 'unknown');
});
test('future clock is bounded and cannot extend TTL beyond reception time', () => {
  assert.equal(assessHealth([check()], [observation({ observedAt: now + 30_001 })], now).checks[0].reason, 'clock_skew');
  assert.equal(assessHealth([check()], [observation({ observedAt: now + 1, receivedAt: now + 1 })], now).checks[0].reason, 'clock_skew');
  assert.equal(assessHealth([check({ ttlMs: 10_000 })], [observation({ observedAt: now + 5_000, receivedAt: now - 10_000 })], now).status, 'unknown');
});
test('invalid evidence and invalid timestamps do not become successful checks', () => {
  for (const patch of [{ quality: 'invalid' }, { quality: 'clock_skew' }, { observedAt: NaN }, { receivedAt: -1 }, { evidenceId: '' }, { outcome: 'normal' }]) {
    assert.equal(assessHealth([check()], [observation(patch)], now).status, 'unknown');
  }
});
test('critical failure remains visible alongside missing evidence', () => {
  const result = assessHealth([check(), check({ id: 'db' })], [observation({ outcome: 'fail' })], now);
  assert.equal(result.status, 'unavailable');
  assert.equal(result.checks[1].reason, 'missing');
});
test('one success cannot average away a missing required check', () => {
  assert.equal(assessHealth([check(), check({ id: 'db' })], [observation()], now).status, 'unknown');
});
test('optional gap remains visible without hiding valid required coverage', () => {
  const result = assessHealth([check(), check({ id: 'extra', required: false, critical: false })], [observation()], now);
  assert.equal(result.status, 'healthy');
  assert.equal(result.checks[1].status, 'unknown');
});
test('ambiguous, foreign or duplicate observations are rejected', () => {
  assert.throws(() => assessHealth([check()], [observation(), observation()], now), /duplicate/);
  assert.throws(() => assessHealth([check()], [observation({ checkId: 'foreign' })], now), /Unexpected/);
  assert.throws(() => assessHealth([check(), check()], [], now), /unique/);
});
test('invalid configuration cannot silently evaluate to healthy', () => {
  assert.throws(() => assessHealth([check({ ttlMs: 0 })], [], now));
  assert.throws(() => assessHealth([check()], [], NaN));
  assert.throws(() => assessHealth([check()], [], now, -1));
});
