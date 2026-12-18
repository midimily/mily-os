// Offline compatibility checks for the proposed product. No deployed instance or credential is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {IdentityStore} from '../p0/identity/store.mjs';
import {readBusinessMonitoring} from '../p0/identity/monitoring.mjs';
import {applicationConfig} from '../p0/collector/application-sample.mjs';
import {validateApplication, validatePlan} from '../p0/collector/application-protocol.mjs';
import {HostQueue} from '../p0/collector/queue.mjs';
import {HostReceiver} from '../p0/collector/receiver.mjs';

const draft = JSON.parse(readFileSync(new URL('../config/products/vite-ai.plan.json', import.meta.url)));
const {product, target, candidate} = draft;
const {serviceUnit, healthProfile, taskKey} = candidate.application;
const plan = validatePlan({serviceUnit, healthProfile, taskKey, ...candidate.policy});
const scope = {businessId:product.businessId, environment:'test'};
const other = {...scope, environment:target.environment};
const now = 10_000_000;

function fixture(t, {install = true} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mily-product-'));
  const identity = new IdentityStore(join(dir, 'identity.sqlite'), () => 10000);
  const receiver = new HostReceiver(join(dir, 'receiver.sqlite'));
  const host = new HostQueue(join(dir, 'host.sqlite'));
  const app = new HostQueue(join(dir, 'app.sqlite'), validateApplication);
  t.after(() => {
    for (const store of [host, app, receiver, identity]) store.close();
    rmSync(dir, {recursive:true, force:true});
  });
  identity.enroll({
    subjects:['alice', 'bob'],
    businesses:[scope, other].map(s => ({id:s.businessId, environment:s.environment, name:product.name})),
    grants:[{subject:'alice', ...scope}, {subject:'bob', ...other}],
  });
  const session = subject => identity.redeem(identity.issue(subject,
    subject + ':' + Buffer.alloc(32, 1).toString('base64'))).token;
  const alice = session('alice'), bob = session('bob');
  const id = 'vite-ai-fixture';
  const credential = install ? receiver.provision({id, ...scope, ttlMs:candidate.host.ttlMs}) : null;
  if (install) receiver.configureApplication(id, plan);
  const read = (kind, token = alice, requested = scope, at = now) =>
    readBusinessMonitoring(identity, {read:(s, time) => kind === 'host'
      ? receiver.read(s, time) : receiver.readApplication(s, time)}, token, requested, () => at);
  return {identity, alice, bob, id, credential, receiver, host, app, read};
}

function application(task = null) {
  const pass = {state:'pass', reason:'ok'};
  return {healthProfile, service:{unit:serviceUnit, restarts:0, ...pass}, live:pass, ready:pass,
    task, taskError:task ? 'ok' : 'not_configured'};
}

test('vite-ai planning profile pins the A3 Product origin and leaves unconfirmed production inputs unset', () => {
  assert.equal(draft.purpose, 'planning-only');
  assert.equal(product.businessId, 'vite-ai');
  assert.equal(product.domain, 'vite-ai.com');
  assert.equal(target.environment, 'production');
  assert.equal(target.lifecycle, 'pending');
  assert.equal(target.platformGrantConfirmed, false);
  assert.equal(target.collectorInstallationId, null);
  assert.equal(target.deployedRevision, null);
  const config = applicationConfig(candidate.application);
  assert.equal(config.baseUrl, 'http://127.0.0.1:3002');
  assert.equal(config.summaryFile, null);
  assert.equal(plan.healthProfile, 'product-v1');
  assert.equal(plan.taskKey, 'approval-notice');
  assert.equal(plan.serviceUnit, 'viteai-product.service');
});

test('vite-ai/test distinguishes a viewer grant alone from an empty, expired or revoked host source', async t => {
  const c = fixture(t, {install:false});
  const ttlMs = candidate.host.ttlMs;
  const sample = c.host.enqueue({cpu:0.2, memory:0.3, disk:0.4, inode:0.1, uptime:1200}, now);
  assert.throws(() => c.receiver.accept(c.alice, sample, now), /installation_invalid/);
  const otherKey = c.receiver.provision({id:'other-host', ...other, ttlMs});
  c.receiver.accept(otherKey, sample, now);
  assert.equal((await c.read('host', c.bob, other)).coverage.fresh, 5);
  await assert.rejects(c.read('host', c.alice, other), /business_not_found/);

  const absent = await c.read('host');
  assert.equal(absent.source.state, 'not_connected');
  assert.equal(absent.source.installationId, null);
  assert.equal(absent.health, 'unknown');
  assert.deepEqual(absent.coverage, {expected:5, applicable:5, fresh:0});
  assert.equal(absent.checks.length, 5);
  for (const check of absent.checks) {
    assert.equal(check.reason, 'missing');
    assert.equal(check.observedAt, null);
    assert.equal(check.receivedAt, null);
    assert.equal(check.value, null);
    assert.equal(check.evidenceId, undefined);
    assert.equal(check.ttlMs, 180000);
  }

  const key = c.receiver.provision({id:c.id, ...scope, ttlMs});
  const empty = await c.read('host');
  assert.equal(empty.source.state, 'enabled');
  assert.ok(empty.checks.every(check => check.reason === 'missing'));
  c.receiver.accept(key, sample, now);
  assert.equal((await c.read('host')).coverage.fresh, 5);
  const expired = await c.read('host', c.alice, scope, now + ttlMs);
  assert.equal(expired.source.state, 'enabled');
  assert.equal(expired.coverage.fresh, 0);
  assert.ok(expired.checks.every(check => check.reason === 'expired'));
  c.receiver.revoke(c.id);
  const revoked = await c.read('host');
  assert.equal(revoked.source.state, 'revoked');
  assert.equal(revoked.coverage.fresh, 0);
});

test('vite-ai isolated queues and authorized reads preserve 5 host + 3 service checks, leaving 4 task gaps', async t => {
  const c = fixture(t);
  for (const kind of ['host', 'application']) {
    const empty = await c.read(kind);
    assert.equal(empty.health, 'unknown');
    assert.equal(empty.coverage.fresh, 0);
  }
  c.host.enqueue({cpu:0.2, memory:0.3, disk:0.4, inode:0.1, uptime:1200}, now);
  c.app.enqueue(application(), now);
  c.host.acknowledge(c.receiver.accept(c.credential, c.host.next(), now));
  c.app.acknowledge(c.receiver.acceptApplication(c.credential, c.app.next(), now));
  assert.equal(c.host.status().queued + c.app.status().queued, 0);
  const host = await c.read('host'), app = await c.read('application');
  assert.deepEqual(host.checks.map(c => c.checkId), candidate.host.checks);
  assert.equal(host.coverage.fresh, 5);
  assert.equal(host.health, 'healthy');
  assert.equal(app.source.installationId, host.source.installationId);
  assert.deepEqual(app.checks.filter(c => c.status === 'pass').map(c => c.checkId), candidate.serviceChecks);
  assert.deepEqual(app.checks.filter(c => c.status === 'unknown').map(c => c.checkId), candidate.taskChecks);
  assert.equal(app.coverage.fresh, 3);
  assert.equal(app.health, 'unknown');
  assert.equal((await c.read('host', c.alice, scope, now + candidate.host.ttlMs)).health, 'unknown');
});

test('vite-ai samples cannot select another product, environment, service or task, or escape revocation', async t => {
  const c = fixture(t);
  const sample = c.app.enqueue(application(), now);
  for (const injected of [{businessId:'other'}, {environment:other.environment}]) {
    assert.throws(() => c.receiver.acceptApplication(c.credential, {...sample, ...injected}, now),
      /invalid_application_sample/);
  }
  const differentService = application();
  differentService.service.unit = 'viteai-callback.service';
  const differentTask = application({schema_version:1, task_key:'wechat-notice', observed_at:now,
    last_heartbeat_at:now, last_success_at:null, backlog:0, oldest_pending_age_seconds:0});
  for (const values of [differentService, differentTask]) {
    assert.throws(() => c.receiver.acceptApplication(c.credential, {...sample, values}, now),
      /application_scope_mismatch/);
  }
  c.receiver.acceptApplication(c.credential, sample, now);
  await assert.rejects(c.read('application', c.bob, scope), /business_not_found/);
  await assert.rejects(c.read('application', c.alice, other), /business_not_found/);
  const untouched = await c.read('application', c.bob, other);
  assert.equal(untouched.source.state, 'not_connected');
  assert.equal(untouched.coverage.fresh, 0);
  c.receiver.revoke(c.id);
  assert.throws(() => c.receiver.acceptApplication(c.credential, sample, now), /installation_invalid/);
  const revoked = await c.read('application');
  assert.equal(revoked.source.state, 'revoked');
  assert.equal(revoked.health, 'unknown');
  assert.equal(revoked.coverage.fresh, 0);
});

test('vite-ai reminder tick cannot prove delivery and a ready failure stays visible with an empty queue', async t => {
  const c = fixture(t);
  const values = application({schema_version:1, task_key:taskKey, observed_at:now,
    last_heartbeat_at:now, last_success_at:null, backlog:0, oldest_pending_age_seconds:0});
  const submit = time => {
    c.app.enqueue(values, time);
    c.app.acknowledge(c.receiver.acceptApplication(c.credential, c.app.next(), time));
  };
  submit(now);
  const initial = await c.read('application');
  assert.equal(initial.checks.find(c => c.checkId === 'task-heartbeat').status, 'pass');
  assert.equal(initial.checks.find(c => c.checkId === 'task-success').status, 'unknown');
  assert.equal(initial.health, 'unknown');
  values.ready = {state:'fail', reason:'http_status'};
  submit(now + 1);
  assert.equal((await c.read('application', c.alice, scope, now + 1)).health, 'unavailable');
});

test('vite-ai fresh service probes do not renew a stale task snapshot, even after accepted redelivery', async t => {
  const c = fixture(t);
  const task = {schema_version:1, task_key:taskKey, observed_at:now, last_heartbeat_at:now,
    last_success_at:now, backlog:0, oldest_pending_age_seconds:0};
  const first = c.app.enqueue(application(task), now);
  c.app.acknowledge(c.receiver.acceptApplication(c.credential, first, now));
  const initial = await c.read('application');
  assert.equal(initial.coverage.fresh, 7);
  assert.equal(initial.summaryScope, 'configured-application-only');
  const later = now + plan.ttlMs;
  assert.equal(c.receiver.acceptApplication(c.credential, first, later).status, 'duplicate');
  const next = c.app.enqueue(application(task), later);
  c.app.acknowledge(c.receiver.acceptApplication(c.credential, next, later));
  const reread = await c.read('application', c.alice, scope, later);
  assert.equal(reread.health, 'unknown');
  assert.equal(reread.coverage.fresh, 3);
  assert.deepEqual(reread.checks.filter(c => c.reason === 'expired').map(c => c.checkId), candidate.taskChecks);
});
