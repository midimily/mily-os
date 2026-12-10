import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';

const schema = JSON.parse(readFileSync(new URL('../packages/monitoring-contracts/schema/ingest-batch.v1.json', import.meta.url)));
const base = JSON.parse(readFileSync(new URL('./fixtures/valid-batch.json', import.meta.url)));
const validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);
const sample = () => structuredClone(base);

test('backup success does not require or imply a verified restore', () => {
  assert.equal(validate(sample()), true, JSON.stringify(validate.errors));
  assert.equal(base.events[1].payload.last_restore_verified_at, null);
});
test('payload kind discriminates task and business completion semantics', () => {
  const batch = sample();
  batch.events = [{ ...batch.events[0], kind: 'task', payload: { task_key: 'queue-1', last_heartbeat_at: null, last_success_at: null, backlog: 0, oldest_pending_age_seconds: null } }];
  assert.equal(validate(batch), true);
  batch.events[0].kind = 'business_result';
  assert.equal(validate(batch), false);
  batch.events[0].payload = { operation_key: 'op-1', status: 'accepted', error_category: null };
  assert.equal(validate(batch), true);
  batch.events[0].payload.status = 'success';
  assert.equal(validate(batch), false);
});
test('dependency failures retain bounded categories', () => {
  const batch = sample();
  batch.events = [{ ...batch.events[0], kind: 'dependency', payload: { dependency_key: 'provider-a', result: 'authentication' } }];
  assert.equal(validate(batch), true);
  batch.events[0].payload.result = 'arbitrary provider response';
  assert.equal(validate(batch), false);
});
test('version, scope injection and unbounded payload fields are refused', () => {
  for (const mutate of [
    b => { b.schema_version = 2; },
    b => { b.business_id = 'foreign-business'; },
    b => { b.events[0].environment_id = 'foreign-env'; },
    b => { b.events[0].payload.command = 'restart'; },
    b => { b.events[0].payload.token = 'test-only'; },
    b => { b.events[0].observed_at = '2026-12-08'; },
    b => { b.events[0].observed_at = 1.5; },
    b => { b.sequence = -1; },
    b => { b.installation_id = ''; },
    b => { b.events = []; },
    b => { b.events = Array.from({ length: 201 }, () => b.events[0]); },
  ]) {
    const batch = sample(); mutate(batch);
    assert.equal(validate(batch), false);
  }
});
test('schema validation does not pretend to enforce resource authorization or event uniqueness', () => {
  const batch = sample(); batch.events.push(structuredClone(batch.events[0]));
  assert.equal(validate(batch), true);
  // Ingest service must reject/ack duplicates and check authenticated installation scope in P3.
});
