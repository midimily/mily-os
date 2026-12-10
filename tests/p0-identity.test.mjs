import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { IdentityStore } from '../p0/identity/store.mjs';
const credential = subject => subject + ':' + Buffer.alloc(32, 7).toString('base64');
import { SESSION_SECONDS, TICKET_SECONDS, validateClaims } from '../p0/identity/policy.mjs';

const fixtures = {
  subjects: ['alice', 'bob', 'empty'],
  businesses: [{ id: 'alpha', environment: 'test', name: 'Alpha test' },
    { id: 'alpha', environment: 'prod', name: 'Alpha production fixture' }, { id: 'beta', environment: 'test', name: 'Beta test' }],
  grants: [{ subject: 'alice', businessId: 'alpha', environment: 'test' },
    { subject: 'bob', businessId: 'beta', environment: 'test' }],
};
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mily-p0-identity-'));
  const path = join(dir, 'identity.sqlite');
  let now = 1_800_000_000;
  let store = new IdentityStore(path, () => now);
  store.enroll(fixtures);
  const raw = new DatabaseSync(path);
  t.after(() => { raw.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { get store() { return store; }, raw, advance: seconds => { now += seconds; },
    restart: () => { store.close(); store = new IdentityStore(path, () => now); } };
}
const status = value => error => error.status === value;

test('identity: registered ticket bindings and one-use exchange prevent replay/substitution', t => {
  const { store } = setup(t);
  const claims = store.issue('alice', credential('alice'));
  assert.throws(() => store.redeem({ ...claims, sub: 'bob' }), status(401));
  assert.throws(() => store.redeem({ ...claims, epoch: 1 }), status(401));
  assert.throws(() => store.redeem({ ...claims, sessionId: '00000000-0000-0000-0000-000000000000' }), status(401));
  const session = store.redeem(claims);
  assert.equal(store.readBusinesses(session.token)[0].id, 'alpha');
  assert.throws(() => store.redeem(claims), status(401));
  assert.throws(() => store.issue('unknown', credential('unknown')), status(403));
});

test('identity: exact ticket and session expiration boundaries fail closed', t => {
  const ctx = setup(t);
  const expired = ctx.store.issue('alice', credential('alice'));
  ctx.advance(TICKET_SECONDS);
  assert.throws(() => ctx.store.redeem(expired), status(401));
  const claims = ctx.store.issue('alice', credential('alice'));
  const session = ctx.store.redeem(claims);
  ctx.advance(SESSION_SECONDS - 1);
  assert.equal(ctx.store.readBusinesses(session.token).length, 1);
  ctx.advance(1);
  assert.throws(() => ctx.store.readBusinesses(session.token), status(401));
});

test('identity: ticket roles, audience, time shape and extended lifetime are rejected', t => {
  const { store } = setup(t);
  const claims = store.issue('alice', credential('alice'));
  for (const patch of [{ roles: ['admin'] }, { aud: 'agent' }, { iss: 'other' }, { exp: claims.exp + 1 },
    { iat: claims.iat + 1 }, { nbf: claims.nbf - 1 }, { epoch: -1 }, { jti: 'bad' }]) {
    assert.throws(() => validateClaims({ ...claims, ...patch }, claims.iat), status(401));
  }
});

test('identity: business and environment authorization is current, including empty and denied reads', t => {
  const { store, raw } = setup(t);
  const session = store.redeem(store.issue('alice', credential('alice')));
  for (const scope of [{ businessId: 'beta', environment: 'test' }, { businessId: 'alpha', environment: 'prod' }]) {
    assert.throws(() => store.readBusinesses(session.token, scope), status(404));
  }
  assert.throws(() => store.readBusinesses(session.token, { businessId: "alpha' OR 1=1", environment: 'test' }), status(400));
  const empty = store.redeem(store.issue('empty', credential('empty')));
  assert.deepEqual(store.readBusinesses(empty.token), []);
  assert.equal(raw.prepare("SELECT count(*) AS n FROM audit WHERE action='business.read.denied'").get().n, 2);
  assert.equal(raw.prepare("SELECT scopes_json FROM audit WHERE actor='empty' AND action='business.read'").get().scopes_json, '[]');
});

test('identity: revocation persists and invalidates pending tickets plus future authorization', t => {
  const ctx = setup(t);
  const session = ctx.store.redeem(ctx.store.issue('alice', credential('alice')));
  const pending = ctx.store.issue('alice', credential('alice'));
  assert.deepEqual(ctx.store.revoke('alice', { businessId: 'alpha', environment: 'test' }), { monitoring: 'applied', upstream: 'pending' });
  ctx.restart();
  assert.deepEqual(ctx.store.readBusinesses(session.token), []);
  assert.throws(() => ctx.store.redeem(pending), status(403));
  assert.throws(() => ctx.store.issue('alice', credential('alice')), status(403));
  assert.throws(() => ctx.store.enroll(fixtures), status(409));
  assert.equal(ctx.raw.prepare('SELECT state FROM revocation_jobs WHERE subject=?').get('alice').state, 'pending');
});

test('identity: disabling a user revokes all their sessions without revoking another user', t => {
  const { store } = setup(t);
  const first = store.redeem(store.issue('alice', credential('alice')));
  const second = store.redeem(store.issue('alice', credential('alice')));
  const bob = store.redeem(store.issue('bob', credential('bob')));
  store.revoke('alice');
  for (const session of [first, second]) assert.throws(() => store.readBusinesses(session.token), status(401));
  assert.equal(store.readBusinesses(bob.token)[0].id, 'beta');
  assert.throws(() => store.issue('alice', credential('alice')), status(403));
  store.logout(bob.token);
  assert.throws(() => store.readBusinesses(bob.token), status(401));
});

test('identity: audit write failure blocks data release and rolls back revocation and redemption', t => {
  const { store, raw } = setup(t);
  const claims = store.issue('alice', credential('alice'));
  const bob = store.redeem(store.issue('bob', credential('bob')));
  raw.exec("CREATE TRIGGER audit_failure BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'audit unavailable'); END");
  assert.throws(() => store.readBusinesses(bob.token), /audit unavailable/);
  assert.throws(() => store.revoke('bob'), /audit unavailable/);
  assert.throws(() => store.redeem(claims), /audit unavailable/);
  raw.exec('DROP TRIGGER audit_failure');
  assert.equal(store.readBusinesses(bob.token).length, 1);
  assert.equal(store.readBusinesses(store.redeem(claims).token).length, 1);
  assert.equal(raw.prepare('SELECT count(*) AS n FROM revocation_jobs').get().n, 0);
});

test('identity: persistent authorization records contain only credential digests', t => {
  const { store, raw } = setup(t);
  const claims = store.issue('alice', credential('alice'));
  const session = store.redeem(claims);
  const records = JSON.stringify(['tickets', 'sessions', 'audit'].map(table => raw.prepare(`SELECT * FROM ${table}`).all()));
  assert.ok(!records.includes(session.token));
  assert.ok(!records.includes(claims.jti));
  assert.match(raw.prepare('SELECT digest FROM sessions').get().digest, /^[a-f0-9]{64}$/);
});

test('identity: browser display identity excludes credentials and cannot outlive logout or expiry', t => {
  const ctx = setup(t);
  const session = ctx.store.redeem(ctx.store.issue('alice', credential('alice')));
  const { sessionRef, ...identity } = ctx.store.describeSession(session.token);
  assert.match(sessionRef, /^[a-f0-9-]{36}$/);
  assert.deepEqual(identity, { subject: 'alice', expiresAt: session.expiresAt });
  ctx.store.logout(session.token);
  assert.throws(() => ctx.store.describeSession(session.token), status(401));
  const next = ctx.store.redeem(ctx.store.issue('alice', credential('alice')));
  ctx.advance(SESSION_SECONDS);
  assert.throws(() => ctx.store.describeSession(next.token), status(401));
});

test('identity: browser identity and logout fail closed when audit persistence fails', t => {
  const { store, raw } = setup(t);
  const session = store.redeem(store.issue('alice', credential('alice')));
  raw.exec("CREATE TRIGGER audit_failure BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'audit unavailable'); END");
  assert.throws(() => store.describeSession(session.token), /audit unavailable/);
  assert.throws(() => store.logout(session.token), /audit unavailable/);
  raw.exec('DROP TRIGGER audit_failure');
  assert.equal(store.describeSession(session.token).subject, 'alice');
  store.logout(session.token);
  assert.throws(() => store.describeSession(session.token), status(401));
});
