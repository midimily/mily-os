/** Shared bounded drain for the CLI and self-service core; all retries retain the same durable command. */
export async function syncDueRevocations(store, send, signal) {
  const result = { attempted: 0, confirmed: 0, deferred: 0, superseded: 0 };
  for (const job of store.pendingRevocations()) {
    if (signal?.aborted) break;
    result.attempted++;
    try {
      const receipt = await send(job);
      if (store.confirmRevocation(job, receipt)) result.confirmed++;
      else result.superseded++;
    } catch (error) {
      const code = ['upstream_unavailable', 'upstream_refused', 'receipt_invalid'].includes(error.code) ? error.code : 'monitor_write_failed';
      try { store.retryRevocation(job, code); } catch { /* Durable pending denial remains; never authorize on failure. */ }
      result.deferred++;
    }
  }
  return result;
}
