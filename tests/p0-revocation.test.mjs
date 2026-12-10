import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { IdentityStore } from '../p0/identity/store.mjs';
const credential = subject => subject + ':' + Buffer.alloc(32, 7).toString('base64');

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mily-revoke-'));
  const path = join(dir, 'auth.sqlite');
  let now = 1_800_000_000;
  let store = new IdentityStore(path, () => now);
  store.enroll({ subjects: ['alice'], businesses: [{ id: 'alpha', environment: 'test', name: 'Alpha' },
    { id: 'beta', environment: 'test', name: 'Beta' }], grants: [{ subject: 'alice', businessId: 'alpha', environment: 'test' },
    { subject: 'alice', businessId: 'beta', environment: 'test' }] });
  const raw = new DatabaseSync(path);
  t.after(() => { raw.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { get store() { return store; }, raw, advance: seconds => { now += seconds; },
    restart() { store.close(); store = new IdentityStore(path, () => now); } };
}
const revoke = store => store.revoke('alice', { businessId: 'alpha', environment: 'test' });
const receipt = job => ({ sub: job.subject, jti: job.commandId, revision: job.revision, operation: job.operation, status: 'applied' });

test('revocation: success unblocks new sessions but cannot restore revoked scope', t => {
  const { store } = setup(t);
  revoke(store);
  assert.throws(() => store.issue('alice', credential('alice')), /upstream_revocation_pending/);
  const [job] = store.pendingRevocations();
  assert.equal(store.confirmRevocation(job, receipt(job)), true);
  assert.deepEqual(store.pendingRevocations(), []);
  const session = store.redeem(store.issue('alice', credential('alice')));
  assert.deepEqual(store.readBusinesses(session.token).map(row => row.id), ['beta']);
  assert.equal(store.confirmRevocation(job, receipt(job)), false);
});

test('revocation: stale acknowledgment/failure cannot clear or delay a newer command', t => {
  const { store } = setup(t);
  revoke(store); const [old] = store.pendingRevocations();
  store.revoke('alice'); const [current] = store.pendingRevocations();
  assert.equal(current.revision, old.revision + 1);
  assert.notEqual(current.commandId, old.commandId);
  assert.equal(store.confirmRevocation(old, receipt(old)), false);
  assert.equal(store.retryRevocation(old, 'upstream_unavailable'), false);
  assert.deepEqual(store.pendingRevocations(), [current]);
  assert.throws(() => store.issue('alice', credential('alice')), /monitor_access_denied/);
});

test('revocation: mismatch or failed audit cannot mark a command as confirmed', t => {
  const { store, raw } = setup(t);
  revoke(store); const [job] = store.pendingRevocations();
  for (const patch of [{ sub: 'other' }, { revision: job.revision + 1 }, { operation: 'disable' }, { status: 'pending' }]) {
    assert.throws(() => store.confirmRevocation(job, { ...receipt(job), ...patch }), /receipt_mismatch/);
  }
  raw.exec("CREATE TRIGGER audit_failure BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'audit unavailable'); END");
  assert.throws(() => store.confirmRevocation(job, receipt(job)), /audit unavailable/);
  raw.exec('DROP TRIGGER audit_failure');
  assert.equal(store.pendingRevocations().length, 1);
  assert.equal(raw.prepare('SELECT count(*) AS n FROM revocation_receipts').get().n, 0);
  assert.throws(() => store.issue('alice', credential('alice')), /upstream_revocation_pending/);
});

test('revocation: retry scheduling survives process state loss and uses capped backoff', t => {
  const ctx = setup(t);
  revoke(ctx.store); const [job] = ctx.store.pendingRevocations();
  ctx.store.retryRevocation(job, 'upstream_unavailable'); ctx.restart();
  assert.deepEqual(ctx.store.pendingRevocations(), []);
  ctx.advance(4); assert.deepEqual(ctx.store.pendingRevocations(), []);
  ctx.advance(1); assert.equal(ctx.store.pendingRevocations()[0].attempts, 1);
  for (let i = 0; i < 8; i++) { ctx.store.retryRevocation(job, 'upstream_unavailable'); ctx.advance(300); }
  ctx.store.retryRevocation(job, 'upstream_unavailable');
  ctx.advance(299); assert.deepEqual(ctx.store.pendingRevocations(), []);
  ctx.advance(1); assert.equal(ctx.store.pendingRevocations().length, 1);
  assert.throws(() => ctx.store.retryRevocation(job, 'secret-bearing-network-error'), /invalid_failure_code/);
});

test('revocation: confirmation never re-enables a disabled identity or replaces disable with revoke', t => {
  const { store } = setup(t);
  store.revoke('alice'); revoke(store);
  const [job] = store.pendingRevocations(); assert.equal(job.operation, 'disable');
  store.confirmRevocation(job, receipt(job));
  assert.throws(() => store.issue('alice', credential('alice')), /monitor_access_denied/);
});

test('revocation: E004 database migration preserves pending denial and assigns a durable command', t => {
  const dir = mkdtempSync(join(tmpdir(), 'mily-legacy-'));
  const path = join(dir, 'legacy.sqlite');
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE users(subject TEXT PRIMARY KEY,enabled INTEGER NOT NULL,epoch INTEGER NOT NULL,sync_pending INTEGER NOT NULL) STRICT;
    CREATE TABLE revocation_jobs(subject TEXT PRIMARY KEY,state TEXT NOT NULL CHECK(state='pending'),reason TEXT NOT NULL,created INTEGER NOT NULL) STRICT;
    INSERT INTO users VALUES('alice',1,0,1); INSERT INTO revocation_jobs VALUES('alice','pending','grant_revoked',1);`);
  old.close();
  const store = new IdentityStore(path);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const [job] = store.pendingRevocations();
  assert.equal(job.revision, 1); assert.match(job.commandId, /^[a-f0-9-]{36}$/);
  assert.throws(() => store.issue('alice', credential('alice')), /upstream_revocation_pending/);
});

test('revocation: identity lookup started before a completed revoke cannot mint a fresh ticket', t => {
  const { store } = setup(t);
  const lookupFence = store.authorizationFence();
  revoke(store);
  const [job] = store.pendingRevocations(); store.confirmRevocation(job, receipt(job));
  assert.throws(() => store.issue('alice', credential('alice'), lookupFence), /identity_changed_retry/);
  assert.equal(store.issue('alice', credential('alice'), store.authorizationFence()).sub, 'alice');
});
