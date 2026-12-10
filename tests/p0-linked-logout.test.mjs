import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { IdentityStore } from '../p0/identity/store.mjs';
import { linkedLogout } from '../p0/identity/linked-logout.mjs';
import { credentialIdentity } from '../p0/identity/credential.mjs';

const first = 'alice:' + Buffer.alloc(32, 7).toString('base64');
const second = 'alice:' + Buffer.alloc(32, 8).toString('base64');
function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), 'mily-linked-'));
  const path = join(directory, 'identity.sqlite');
  let store = new IdentityStore(path);
  store.enroll({ subjects: ['alice'], businesses: [{ id: 'alpha', environment: 'test', name: 'Synthetic' }],
    grants: [{ subject: 'alice', businessId: 'alpha', environment: 'test' }] });
  const raw = new DatabaseSync(path);
  t.after(() => { raw.close(); store.close(); rmSync(directory, { recursive: true, force: true }); });
  return { get store() { return store; }, raw, path, restart() { store.close(); store = new IdentityStore(path); } };
}
const issue = (store, credential = first) => store.issue('alice', credential);
const session = (store, credential) => store.redeem(issue(store, credential));

test('linked logout: credential binding rejects absent, mismatched and noncanonical credentials', t => {
  const { store } = setup(t);
  assert.throws(() => store.issue('alice'), /invalid_upstream_session/);
  assert.throws(() => store.issue('alice', first.replace('alice:', 'bob:')), /identity_binding_mismatch/);
  const canonical = 'alice:' + Buffer.alloc(32).toString('base64');
  assert.throws(() => credentialIdentity(canonical.slice(0, -2) + 'B='), /invalid_upstream_session/);
});

test('linked logout: pending denial fences tickets, in-flight identity results and existing sessions by credential', t => {
  const { store } = setup(t), old = session(store), other = session(store, second);
  const pendingTicket = issue(store), observedFence = store.authorizationFence();
  assert.deepEqual(store.beginCredentialLogout(first), { confirmed: false });
  assert.throws(() => store.describeSession(old.token), /invalid_session/);
  assert.throws(() => store.redeem(pendingTicket), /invalid_ticket/);
  assert.throws(() => store.issue('alice', first, observedFence), /upstream_session_ended/);
  assert.equal(store.describeSession(other.token).subject, 'alice');
  assert.equal(session(store, second).token.length, 43);
});

test('linked logout: request failure survives restart, retry confirms once and does not revoke a new login', async t => {
  const ctx = setup(t), old = session(ctx.store);
  await assert.rejects(linkedLogout(ctx.store, async () => { throw new Error('unavailable'); })(first), /unavailable/);
  ctx.restart(); assert.throws(() => ctx.store.describeSession(old.token), /invalid_session/);
  const fresh = session(ctx.store, second); let calls = 0;
  const end = linkedLogout(ctx.store, async () => { calls++; });
  await end(first); await end(first); assert.equal(calls, 1);
  assert.equal(ctx.store.describeSession(fresh.token).subject, 'alice');
  assert.equal(ctx.raw.prepare("SELECT count(*) n FROM audit WHERE action='credential.logout.confirm'").get().n, 1);
});

test('linked logout: audit failure before dispatch rolls back denial; failure after dispatch keeps retry pending', async t => {
  const { store, raw } = setup(t), old = session(store); let calls = 0;
  const end = linkedLogout(store, async () => { calls++; });
  raw.exec("CREATE TRIGGER audit_failure BEFORE INSERT ON audit WHEN NEW.action='credential.logout.begin' BEGIN SELECT RAISE(ABORT,'audit unavailable'); END");
  await assert.rejects(end(first), /audit unavailable/); assert.equal(calls, 0);
  assert.equal(store.describeSession(old.token).subject, 'alice');
  raw.exec("DROP TRIGGER audit_failure; CREATE TRIGGER audit_failure BEFORE INSERT ON audit WHEN NEW.action='credential.logout.confirm' BEGIN SELECT RAISE(ABORT,'audit unavailable'); END");
  await assert.rejects(end(first), /audit unavailable/); assert.equal(calls, 1);
  assert.throws(() => store.describeSession(old.token), /invalid_session/);
  assert.deepEqual(store.beginCredentialLogout(first), { confirmed: false });
  raw.exec('DROP TRIGGER audit_failure'); await end(first); assert.equal(calls, 2);
});

test('linked logout: concurrent delayed acknowledgements cannot affect another credential or duplicate confirmation', async t => {
  const { store } = setup(t); let release;
  const barrier = new Promise(resolve => { release = resolve; });
  const end = linkedLogout(store, () => barrier);
  const operations = [end(first), end(first)];
  const fresh = session(store, second);
  release(); await Promise.all(operations);
  assert.equal(store.describeSession(fresh.token).subject, 'alice');
  assert.deepEqual(store.beginCredentialLogout(first), { confirmed: true });
});

test('linked logout: storage and audit never contain raw workshop credentials', async t => {
  const { store, raw } = setup(t); session(store); await linkedLogout(store, async () => {})(first);
  const records = JSON.stringify(['tickets','sessions','audit','credential_ends'].map(table => raw.prepare(`SELECT * FROM ${table}`).all()));
  assert.ok(!records.includes(first)); assert.ok(!records.includes(first.split(':')[1]));
  assert.equal(raw.prepare('SELECT upstream_digest FROM sessions').get().upstream_digest, createHash('sha256').update(first).digest('hex'));
});

test('linked logout: v2 migration invalidates unbound sessions and tickets once, retaining new v3 sessions on reopen', t => {
  const ctx = setup(t), legacySession = session(ctx.store), legacyTicket = issue(ctx.store);
  // Reconstruct the actual v2 table shape while retaining persisted rows and existing account/grant state.
  ctx.raw.exec(`DROP INDEX tickets_upstream; DROP INDEX sessions_upstream;
    ALTER TABLE tickets DROP COLUMN upstream_digest; ALTER TABLE sessions DROP COLUMN upstream_digest;
    DROP TABLE credential_ends; DROP TABLE all_logout_requests; DROP TABLE workspace_bindings; PRAGMA user_version=2;`);
  ctx.restart();
  assert.throws(() => ctx.store.describeSession(legacySession.token), /invalid_session/);
  assert.throws(() => ctx.store.redeem(legacyTicket), /invalid_ticket/);
  assert.equal(ctx.raw.prepare('PRAGMA user_version').get().user_version, 5);
  const fresh = session(ctx.store); ctx.restart();
  assert.equal(ctx.store.readBusinesses(fresh.token).length, 1);
});

test('linked logout: migration audit failure rolls back schema and legacy invalidation together', t => {
  const ctx = setup(t); session(ctx.store);
  ctx.raw.exec(`DROP INDEX tickets_upstream; DROP INDEX sessions_upstream;
    ALTER TABLE tickets DROP COLUMN upstream_digest; ALTER TABLE sessions DROP COLUMN upstream_digest;
    DROP TABLE credential_ends; DROP TABLE all_logout_requests; DROP TABLE workspace_bindings; PRAGMA user_version=2;
    CREATE TRIGGER migration_audit_failure BEFORE INSERT ON audit WHEN NEW.action='schema.v3.invalidate-unbound'
      BEGIN SELECT RAISE(ABORT,'migration audit unavailable'); END;`);
  assert.throws(() => new IdentityStore(ctx.path), /migration audit unavailable/);
  assert.equal(ctx.raw.prepare('PRAGMA user_version').get().user_version, 2);
  assert.equal(ctx.raw.prepare('SELECT revoked FROM sessions').get().revoked, 0);
  assert.equal(ctx.raw.prepare("SELECT count(*) n FROM sqlite_master WHERE name='credential_ends'").get().n, 0);
  ctx.raw.exec('DROP TRIGGER migration_audit_failure'); ctx.restart();
  assert.equal(ctx.raw.prepare('SELECT revoked FROM sessions').get().revoked, 1);
});
