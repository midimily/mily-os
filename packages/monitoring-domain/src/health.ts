import type { CheckObservation, ExpectedCheck, HealthStatus } from '../../monitoring-contracts/src/index.js';

/** Reasons remain visible even when a known failure determines the overall status. */
export type CheckAssessment = {
  checkId: string;
  status: 'pass' | 'fail' | 'unknown' | 'not_applicable';
  reason: 'fresh' | 'missing' | 'expired' | 'invalid' | 'clock_skew' | 'not_applicable';
  evidenceId?: string;
};

/** A deterministic result; caller separately displays administrative state and coverage. */
export type HealthAssessment = { status: HealthStatus; checks: CheckAssessment[] };

/**
 * Reduces an authorized expected-check set at one explicit instant.
 * Historical events must be normalized to one latest observation per check upstream.
 * This function neither authenticates a caller nor evaluates Prometheus alert durations.
 */
export const assessHealth = (
  expected: readonly ExpectedCheck[],
  observations: readonly CheckObservation[],
  now: number,
  maxClockSkewMs = 30_000,
): HealthAssessment => {
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(maxClockSkewMs) || maxClockSkewMs < 0) {
    throw new Error('Invalid evaluation time or clock tolerance');
  }
  const ids = new Set<string>();
  for (const check of expected) {
    if (!check.id || ids.has(check.id) || !Number.isSafeInteger(check.ttlMs) || check.ttlMs <= 0) {
      throw new Error('Expected checks require unique IDs and positive TTLs');
    }
    ids.add(check.id);
  }
  const latest = new Map<string, CheckObservation>();
  for (const observation of observations) {
    if (!ids.has(observation.checkId) || latest.has(observation.checkId)) {
      throw new Error('Unexpected or duplicate check observation');
    }
    latest.set(observation.checkId, observation);
  }
  const checks = expected.map((check): CheckAssessment => {
    if (!check.applicable) return { checkId: check.id, status: 'not_applicable', reason: 'not_applicable' };
    const observation = latest.get(check.id);
    if (!observation) return { checkId: check.id, status: 'unknown', reason: 'missing' };
    const base = { checkId: check.id, evidenceId: observation.evidenceId };
    if (![observation.observedAt, observation.receivedAt].every(t => Number.isSafeInteger(t) && t >= 0)
        || !observation.evidenceId || !['pass', 'fail'].includes(observation.outcome)) {
      return { ...base, status: 'unknown', reason: 'invalid' };
    }
    if (observation.observedAt > now + maxClockSkewMs || observation.receivedAt > now
        || observation.observedAt > observation.receivedAt + maxClockSkewMs
        || observation.quality === 'clock_skew') {
      return { ...base, status: 'unknown', reason: 'clock_skew' };
    }
    if (observation.quality !== 'valid') return { ...base, status: 'unknown', reason: 'invalid' };
    // A future client clock cannot extend freshness beyond the server's receive time.
    if (now - Math.min(observation.observedAt, observation.receivedAt) >= check.ttlMs) {
      return { ...base, status: 'unknown', reason: 'expired' };
    }
    return { ...base, status: observation.outcome, reason: 'fresh' };
  });
  const criticalFailure = checks.some((c, i) => c.status === 'fail' && expected[i]?.critical);
  const failure = checks.some(c => c.status === 'fail');
  const requiredUnknown = checks.some((c, i) => c.status === 'unknown' && expected[i]?.required);
  const noRequiredCoverage = !expected.some(c => c.required && c.applicable);
  const status: HealthStatus = criticalFailure ? 'unavailable'
    : failure ? 'degraded'
    : requiredUnknown || noRequiredCoverage ? 'unknown' : 'healthy';
  return { status, checks };
};
