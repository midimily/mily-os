// v2 checks only the wire shape and declared bindings. Permissions, time and
// persistence are properties of the receiver, never of a client-supplied file.
import {exact} from '../../p0/collector/application-protocol.mjs';
import {validateManifest, validateSample} from './contract.mjs';

export const BATCH_BYTES = 8192;

export function seriesKey(event) {
  const dimensions = Object.entries(event.sample.dimensions ?? {});
  dimensions.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return JSON.stringify([event.definition_id, dimensions]);
}

export function validateBatch(manifest, planRevision, batch) {
  validateManifest(manifest);
  if (!exact(batch, ['schema_version','plan_revision','stream_id','sequence','events']) ||
      batch.schema_version !== 2 || typeof batch.stream_id !== 'string' ||
      !/^[a-f0-9]{32}$/.test(batch.stream_id) ||
      !Number.isSafeInteger(batch.sequence) || batch.sequence <= 0 ||
      !Array.isArray(batch.events) || !batch.events.length || batch.events.length > 32) {
    throw Error('invalid_batch');
  }
  if (typeof planRevision !== 'string' || !/^[a-f0-9]{64}$/.test(planRevision) ||
      batch.plan_revision !== planRevision) throw Error('plan_mismatch');
  if (Buffer.byteLength(JSON.stringify(batch)) > BATCH_BYTES) throw Error('batch_too_large');

  const definitions = new Map(manifest.definitions.map(d => [d.id, d]));
  const seen = new Set();
  for (const event of batch.events) {
    if (!exact(event, ['definition_id','definition_version','resource_key','sample'])) {
      throw Error('invalid_event');
    }
    const d = definitions.get(event.definition_id);
    if (!d || event.definition_version !== d.version || event.resource_key !== d.resource) {
      throw Error('event_binding_mismatch');
    }
    validateSample(d, event.sample);
    const key = seriesKey(event);
    if (seen.has(key)) throw Error('duplicate_series');
    seen.add(key);
  }
}

export function matchBatchReceipt(batch, receipt) {
  if (!exact(receipt, ['plan_revision','stream_id','sequence','status']) ||
      receipt.plan_revision !== batch.plan_revision || receipt.stream_id !== batch.stream_id ||
      receipt.sequence !== batch.sequence || !['stored','duplicate'].includes(receipt.status)) {
    throw Error('receipt_mismatch');
  }
}
