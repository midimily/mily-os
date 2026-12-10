import { readFile } from 'node:fs/promises';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { assessHealth } from '../dist/monitoring-domain/src/health.js';

const schema = JSON.parse(await readFile(new URL('../packages/monitoring-contracts/schema/ingest-batch.v1.json', import.meta.url)));
const batch = JSON.parse(await readFile(new URL('../tests/fixtures/valid-batch.json', import.meta.url)));
const validate = new Ajv2020().compile(schema);
if (!validate(batch)) throw new Error(JSON.stringify(validate.errors));
const now = batch.sent_at;
const checks = [{ id: 'demo-check', required: true, critical: true, applicable: true, ttlMs: 90_000 }];
const observations = [{ checkId: 'demo-check', observedAt: now, receivedAt: now, quality: 'valid', outcome: 'pass', evidenceId: 'synthetic-evidence' }];
console.log(JSON.stringify({
  kind: 'local-synthetic-demo',
  note: '仅本地契约与状态演示，没有采集器、服务器、数据库或生产连接。',
  validBatch: true,
  fresh: assessHealth(checks, observations, now),
  afterTtl: assessHealth(checks, observations, now + 90_000),
}, null, 2));
