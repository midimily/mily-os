import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { IdentityStore } from '../p0/identity/store.mjs';
import { syncDueRevocations } from '../p0/identity/sync-work.mjs';
import { AccessError } from '../p0/identity/policy.mjs';

const credential = (subject, byte = 7) => subject + ':' + Buffer.alloc(32, byte).toString('base64');
const receipt = job => ({ sub: job.subject, jti: job.commandId, revision: job.revision, operation: job.operation, status: 'applied' });
function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), 'mily-all-logout-')), path = join(directory, 'identity.sqlite');
  let now = 1_800_000_000, store = new IdentityStore(path, () => now);
  store.enroll({ subjects: ['alice','bob'], businesses: [{ id:'alpha', environment:'test', name:'Synthetic' }],
    grants: ['alice','bob'].map(subject => ({ subject, businessId:'alpha', environment:'test' })) });
  const raw = new DatabaseSync(path);
  t.after(() => { raw.close(); store.close(); rmSync(directory, { recursive:true, force:true }); });
  return { get store() { return store; }, raw, path, advance(seconds) { now += seconds; },
    restart() { store.close(); store = new IdentityStore(path, () => now); } };
}
function login(store, subject = 'alice', byte = 7) {
  const result = store.redeem(store.issue(subject, credential(subject, byte)));
  return { ...result, ref: store.describeSession(result.token).sessionRef };
}
const start = (store, session, id = randomUUID()) => ({ id, ...store.logoutAll(session.token, id, session.ref) });

test('all logout: subject comes from session and stale displayed session cannot target a replaced cookie', t => {
  const { store } = setup(t), alice = login(store), bob = login(store,'bob');
  assert.throws(() => store.logoutAll(bob.token,randomUUID(),alice.ref), /session_changed/);
  assert.throws(() => store.logoutAll('invalid',randomUUID(),alice.ref), /invalid_session/);
  assert.throws(() => store.logoutAll(alice.token,'invalid',alice.ref), /invalid_logout_id/);
  assert.equal(store.readBusinesses(alice.token).length,1); assert.equal(store.readBusinesses(bob.token).length,1);
});

test('all logout: one durable command invalidates all own sessions and tickets, retaining other accounts and grants', t => {
  const { store, raw } = setup(t), alice = login(store), second = login(store,'alice',8), bob = login(store,'bob');
  const ticket = store.issue('alice',credential('alice')), fence = store.authorizationFence();
  const request = start(store,alice); assert.equal(request.status,'pending');
  assert.deepEqual(store.logoutAll(alice.token,request.id,alice.ref),{status:'pending'});
  assert.equal(store.pendingRevocations().length,1);
  for (const token of [alice.token,second.token]) assert.throws(() => store.readBusinesses(token), /invalid_session/);
  assert.throws(() => store.redeem(ticket), /upstream_revocation_pending/);
  assert.throws(() => store.issue('alice',credential('alice'),fence), /identity_changed_retry/);
  assert.equal(store.readBusinesses(bob.token).length,1);
  assert.equal(raw.prepare("SELECT enabled FROM users WHERE subject='alice'").get().enabled,1);
  assert.equal(raw.prepare("SELECT count(*) n FROM grants WHERE subject='alice'").get().n,1);
  const records=JSON.stringify(raw.prepare('SELECT * FROM all_logout_requests').all()); assert.ok(!records.includes(alice.token));
});

test('all logout: retired proof can only query/replay its exact request and never revokes later login', t => {
  const { store } = setup(t), alice = login(store), bob = login(store,'bob'), request = start(store,alice);
  const [job] = store.pendingRevocations(); store.confirmRevocation(job,receipt(job));
  const fresh = login(store,'alice',9);
  assert.deepEqual(store.logoutAll(alice.token,request.id,alice.ref),{status:'complete'});
  assert.deepEqual(store.logoutAllStatus(alice.token,request.id),{status:'complete'});
  assert.throws(() => store.logoutAll(alice.token,randomUUID(),alice.ref), /invalid_session/);
  for (const session of [bob,fresh]) assert.throws(() => store.logoutAllStatus(session.token,request.id), /invalid_logout_receipt/);
  assert.equal(store.readBusinesses(fresh.token).length,1); assert.equal(store.pendingRevocations().length,0);
});

test('all logout: request audit failure atomically retains sessions and leaves no queued command', t => {
  const { store, raw } = setup(t), alice=login(store);
  raw.exec("CREATE TRIGGER audit_failure BEFORE INSERT ON audit WHEN NEW.action='logout.all.request' BEGIN SELECT RAISE(ABORT,'audit unavailable'); END");
  assert.throws(() => start(store,alice), /audit unavailable/);
  assert.equal(store.describeSession(alice.token).subject,'alice'); assert.deepEqual(store.pendingRevocations(),[]);
  assert.equal(raw.prepare('SELECT count(*) n FROM all_logout_requests').get().n,0);
});

test('all logout: confirmation audit failure cannot release pending gate or claim a completed operation', t => {
  const { store, raw } = setup(t), alice=login(store), request=start(store,alice), [job]=store.pendingRevocations();
  raw.exec("CREATE TRIGGER audit_failure BEFORE INSERT ON audit WHEN NEW.action='logout.all.confirm' BEGIN SELECT RAISE(ABORT,'audit unavailable'); END");
  assert.throws(() => store.confirmRevocation(job,receipt(job)), /audit unavailable/);
  assert.deepEqual(store.logoutAllStatus(alice.token,request.id),{status:'pending'});
  assert.throws(() => login(store), /upstream_revocation_pending/);
  assert.equal(raw.prepare('SELECT count(*) n FROM revocation_receipts').get().n,0);
  raw.exec('DROP TRIGGER audit_failure'); store.confirmRevocation(job,receipt(job));
  assert.deepEqual(store.logoutAllStatus(alice.token,request.id),{status:'complete'});
});

test('all logout: newer operator disable coalesces completion without enabling the account', t => {
  const { store }=setup(t), alice=login(store), request=start(store,alice), [old]=store.pendingRevocations();
  store.revoke('alice'); const [current]=store.pendingRevocations();
  assert.equal(store.confirmRevocation(old,receipt(old)),false);
  assert.deepEqual(store.logoutAllStatus(alice.token,request.id),{status:'pending'});
  store.confirmRevocation(current,receipt(current));
  assert.deepEqual(store.logoutAllStatus(alice.token,request.id),{status:'complete'});
  assert.throws(() => login(store), /monitor_access_denied/);
});

test('all logout: failed delivery persists backoff and original proof across restart; valid receipt completes once', async t => {
  const ctx=setup(t), alice=login(ctx.store), request=start(ctx.store,alice);
  const failed=await syncDueRevocations(ctx.store, async () => { throw new AccessError(503,'receipt_invalid'); });
  assert.equal(failed.deferred,1); ctx.restart();
  assert.deepEqual(ctx.store.logoutAllStatus(alice.token,request.id),{status:'pending'});
  assert.deepEqual(ctx.store.pendingRevocations(),[]); ctx.advance(5);
  const result=await syncDueRevocations(ctx.store,async job => receipt(job)); assert.equal(result.confirmed,1);
  assert.equal((await syncDueRevocations(ctx.store,async () => { throw new Error('unexpected delivery'); })).attempted,0);
  assert.deepEqual(ctx.store.logoutAllStatus(alice.token,request.id),{status:'complete'});
});

test('all logout: v3 migration preserves existing sessions and linked-logout denial', t => {
  const ctx=setup(t), alice=login(ctx.store), bob=login(ctx.store,'bob');
  ctx.store.beginCredentialLogout(credential('bob'));
  ctx.raw.exec('DROP TABLE all_logout_requests; DROP TABLE workspace_bindings; PRAGMA user_version=3;'); ctx.restart();
  assert.equal(ctx.raw.prepare('PRAGMA user_version').get().user_version,5);
  assert.equal(ctx.store.readBusinesses(alice.token).length,1);
  assert.throws(() => ctx.store.describeSession(bob.token), /invalid_session/);
  const request=start(ctx.store,alice); ctx.restart();
  assert.deepEqual(ctx.store.logoutAllStatus(alice.token,request.id),{status:'pending'});
});

test('all logout: v4 migration audit failure preserves v3 schema and existing login', t => {
  const ctx=setup(t), alice=login(ctx.store);
  ctx.raw.exec("DROP TABLE all_logout_requests; DROP TABLE workspace_bindings; PRAGMA user_version=3; CREATE TRIGGER migration_failure BEFORE INSERT ON audit WHEN NEW.action='schema.v4.logout-all' BEGIN SELECT RAISE(ABORT,'migration failed'); END");
  assert.throws(() => new IdentityStore(ctx.path), /migration failed/);
  assert.equal(ctx.raw.prepare('PRAGMA user_version').get().user_version,3);
  assert.equal(ctx.raw.prepare("SELECT count(*) n FROM sqlite_master WHERE name='all_logout_requests'").get().n,0);
  ctx.raw.exec('DROP TRIGGER migration_failure'); ctx.restart();
  assert.equal(ctx.store.readBusinesses(alice.token).length,1);
});
