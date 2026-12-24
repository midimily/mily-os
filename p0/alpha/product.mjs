// Installed evidence only. Shared with the browser so a late refresh cannot extend a TTL.
export const groups = {
  host: ['cpu','memory','disk','inode','uptime'],
  service: ['service','live','ready'],
  task: ['task-heartbeat','task-success','task-backlog','task-oldest']
};

// Alpha keeps its original 12 checks. The local Beta profile follows the
// registered installation, never the number of rows that happened to arrive.
export function profileGroups(profile) {
  if(profile===undefined||profile==='application')return groups;
  if(profile==='host')return {host:groups.host};
  if(profile==='none')return {};
  throw Error('invalid_monitoring_profile');
}

export function evaluateProduct(snapshot, now) {
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(snapshot.evaluatedAt) || now < snapshot.evaluatedAt) throw Error('invalid_product_clock');
  const selected=profileGroups(snapshot.baseProfile);
  const ids = Object.values(selected).flat();
  if (snapshot.checks.length !== ids.length || snapshot.checks.some((c,i) =>
    c.checkId !== ids[i] || (c.reason === 'fresh'
      ? !['pass','fail'].includes(c.status) || !Number.isSafeInteger(c.expiresAt) || !c.evidenceId || c.value == null
      : c.status !== 'unknown' || c.value !== null))) throw Error('invalid_product_checks');
  const checks = snapshot.checks.map(c => c.reason === 'fresh' && now >= c.expiresAt
    ? {...c, reason:'expired', status:'unknown', value:null} : c);
  const coverage = {fresh:0, applicable:checks.length, failed:0, expired:0};
  const byGroup = {};
  let criticalFailure = false;
  for (const [group, ids] of Object.entries(selected)) {
    const rows = ids.map(id => checks.find(c => c.checkId === id));
    const fresh = rows.filter(c => c.reason === 'fresh').length;
    const failed = rows.filter(c => c.status === 'fail').length;
    if (group === 'service' && failed) criticalFailure = true;
    byGroup[group] = {fresh, applicable:ids.length, failed};
    coverage.fresh += fresh;
    coverage.failed += failed;
    coverage.expired += rows.filter(c => c.reason === 'expired').length;
  }
  // A host threshold crossing is not evidence of an application outage.
  const health = criticalFailure ? 'unavailable' : coverage.failed ? 'degraded'
    : snapshot.baseProfile===undefined && coverage.fresh === coverage.applicable && coverage.fresh > 0 ? 'healthy' : 'unknown';
  const deadlines = checks.filter(c => c.reason === 'fresh').map(c => c.expiresAt);
  return {...snapshot, checks, coverage, byGroup, health, nextExpiry:deadlines.length ? Math.min(...deadlines) : null};
}
