// A reader can distinguish delivery activity from evidence freshness. No global
// counters or other installations are exposed. Evaluation is on demand, with no timer.
export function reception({binding, snapshot, activatedAt, authorized, lastStoredAt, used, limit}) {
  const {evaluatedAt:now,checks}=snapshot;
  const intervals=new Map(binding.manifest.definitions.map(d=>[d.id,d.interval_seconds]));
  const permitted=key=>Array.isArray(authorized)?authorized.includes(key):authorized;
  const registration=checks.every(c=>permitted(c.resourceKey))?'enabled':
    checks.some(c=>permitted(c.resourceKey))?'partial':'revoked';
  const series=checks.map((c,i)=>{
    const firstDueAt=activatedAt+Math.max(binding.ttlMs,intervals.get(c.definitionId)*3000);
    let state;
    if (!permitted(c.resourceKey)) state='revoked';
    else if (activatedAt>now+5000 || lastStoredAt>now+5000 || c.quality==='clock_skew') state='clock_skew';
    else if (c.quality==='expired') state='expired';
    else if (c.receivedAt===null) state=now<firstDueAt?'awaiting_first':'overdue';
    else if (c.quality==='missing') state='empty_sample';
    else state=c.quality;
    return {check:i+1,definitionId:c.definitionId,dimensions:c.dimensions,state,
      firstDueAt,receivedAt:c.receivedAt,expiresAt:c.expiresAt,evidenceId:c.evidenceId};
  });
  const remaining=used===null ? null : limit-used;
  const blockers=[];
  if (registration!=='enabled') blockers.push('grant_revoked');
  if (used===null || series.some(s=>s.state==='clock_skew')) blockers.push('check_clock');
  if (remaining===0) blockers.push('daily_budget_exhausted');
  if (series.some(s=>s.state==='overdue')) blockers.push('no_first_sample');
  if (series.some(s=>s.state==='expired')) blockers.push('expired_evidence');
  return {scope:snapshot.scope,planRevision:snapshot.planRevision,registration,activatedAt,
    evaluatedAt:now,lastStoredAt,utcPoints:{used,limit,remaining},series,blockers,health:'unknown'};
}
