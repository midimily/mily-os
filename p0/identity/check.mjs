import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { randomBytes, randomUUID, generateKeyPairSync } from 'node:crypto';
import { platform, arch, release } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { newWebSocketRpcSession } from 'capnweb';
import { SignJWT, decodeJwt, importPKCS8 } from 'jose';
import { Processes } from './processes.mjs';
import { KEY_ID } from './policy.mjs';

process.umask(0o077);
const manifest = JSON.parse(await readFile('manifest.json', 'utf8'));
const binary = process.env.P0_WORKERD;
if (!binary) throw new Error('P0_WORKERD required');
const report = { kind: 'identity-bridge-integration', baseline: manifest.baseline,
  environment: { platform: platform(), arch: arch(), release: release(), node: process.version },
  workerd: execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim(), startedAt: new Date().toISOString(), tests: [], passed: false };
const children = new Processes();
const secrets = [];
const remember = value => { assert.ok(typeof value === 'string' && value.length > 20, 'Expected credential'); secrets.push(value); return value; };
const operator = (...args) => execFileSync(process.execPath, ['identity-manage.mjs', ...args], { encoding: 'utf8', timeout: 10000 });
let upstream, monitor, api, aliceUpstream, bobUpstream, aliceSession, bobSession, pending;
const keypair = generateKeyPairSync('ed25519');
const privatePem = keypair.privateKey.export({ type: 'pkcs8', format: 'pem' });
const publicPem = keypair.publicKey.export({ type: 'spki', format: 'pem' });
const signer = await importPKCS8(privatePem, 'EdDSA');
const test = async (name, fn) => {
  const started = Date.now();
  try { await fn(); if (children.interrupted) throw new Error('Interrupted'); report.tests.push({ name, status: 'passed', durationMs: Date.now() - started }); }
  catch (error) { report.tests.push({ name, status: 'failed' }); throw error; }
};
async function request(path, token, method = 'GET', extra = {}) {
  const response = await fetch(monitor.origin + '/monitor/v1/' + path, { method,
    headers: { Authorization: `Bearer ${token}`, ...extra.headers }, ...(extra.body ? { body: extra.body } : {}), signal: AbortSignal.timeout(8000) });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return { status: response.status, body: await response.json() };
}
function expectStatus(response, status) { assert.equal(response.status, status, `HTTP status; code=${response.body.error ?? 'success'}`); return response.body; }
const ticket = async token => remember(expectStatus(await request('auth/ticket', token, 'POST'), 200).ticket);
const session = async value => remember(expectStatus(await request('auth/session', value, 'POST'), 200).token);
const startMonitor = () => children.start('monitor', process.execPath, ['identity-server.mjs']);
const sign = (claims, header = { alg: 'EdDSA', kid: KEY_ID, typ: 'JWT' }) => new SignJWT(claims).setProtectedHeader(header).sign(signer);

try {
  await test('upstream-identity-to-scoped-independent-session', async () => {
    upstream = await children.start('workerd', binary, ['serve', '--experimental', '--socket-addr=http=127.0.0.1:0',
      '--socket-addr=contracts=127.0.0.1:0', '--control-fd=3', 'workshop.capnp'], true);
    api = newWebSocketRpcSession(upstream.origin.replace('http:', 'ws:') + '/api');
    aliceUpstream = remember(await api.createAccount('alice', 'P0 synthetic Alice', new Uint8Array(randomBytes(32))));
    bobUpstream = remember(await api.createAccount('bob', 'P0 synthetic Bob', new Uint8Array(randomBytes(32))));
    await writeFile('identity-private.pem', privatePem, { mode: 0o600 });
    await writeFile('identity-public.pem', publicPem, { mode: 0o600 });
    await writeFile('identity-config.json', JSON.stringify({ upstreamOrigin: upstream.origin }));
    await writeFile('identity-fixtures.json', JSON.stringify({ subjects: ['alice', 'bob'], businesses: [
      { id: 'alpha', environment: 'test', name: 'Alpha synthetic test' },
      { id: 'alpha', environment: 'prod', name: 'Alpha synthetic prod' },
      { id: 'beta', environment: 'test', name: 'Beta synthetic test' }], grants: [
      { subject: 'alice', businessId: 'alpha', environment: 'test' },
      { subject: 'bob', businessId: 'beta', environment: 'test' }] }));
    operator('enroll');
    monitor = await startMonitor();
    const value = await ticket(aliceUpstream);
    assert.equal(decodeJwt(value).sub, 'alice');
    assert.equal(decodeJwt(value).exp - decodeJwt(value).iat, 300);
    aliceSession = await session(value);
    bobSession = await session(await ticket(bobUpstream));
    const list = expectStatus(await request('businesses', aliceSession), 200).businesses;
    assert.deepEqual(list.map(row => [row.id, row.environment]), [['alpha', 'test']]);
    expectStatus(await request('businesses/alpha/test', aliceSession), 200);
    expectStatus(await request('businesses/beta/test', aliceSession), 404);
    expectStatus(await request('businesses/alpha/prod', aliceSession), 404);
    expectStatus(await request('businesses/alpha/test', bobSession), 404);
    assert.notEqual(monitor.child.pid, upstream.child.pid);
  });
  await test('invalid-upstream-and-unenrolled-identity-refused', async () => {
    expectStatus(await request('auth/ticket', 'invalid-token', 'POST'), 401);
    expectStatus(await request('auth/ticket', 'alice:not-a-valid-session', 'POST'), 401);
    const outsider = remember(await api.createAccount('outsider', 'P0 unenrolled user', new Uint8Array(randomBytes(32))));
    expectStatus(await request('auth/ticket', outsider, 'POST'), 403);
  });
  await test('signature-audience-expiration-and-claim-refusals', async () => {
    const valid = await ticket(aliceUpstream);
    const claims = decodeJwt(valid);
    const parts = valid.split('.');
    parts[2] = (parts[2][0] === 'A' ? 'B' : 'A') + parts[2].slice(1);
    expectStatus(await request('auth/session', parts.join('.'), 'POST'), 401);
    const expired = Math.floor(Date.now() / 1000) - 301;
    for (const patch of [{ aud: 'mily-agent' }, { iss: 'unknown' }, { iat: expired, nbf: expired, exp: expired + 300 },
      { iat: claims.iat + 30, nbf: claims.nbf + 30, exp: claims.exp + 30 }, { exp: claims.exp + 1 },
      { roles: ['admin'] }, { sub: 'bob' }, { jti: randomUUID() }]) {
      expectStatus(await request('auth/session', await sign({ ...claims, ...patch }), 'POST'), 401);
    }
    expectStatus(await request('auth/session', await sign(claims, { alg: 'EdDSA', typ: 'JWT', kid: 'unknown' }), 'POST'), 401);
    const unsigned = parts.slice(0, 2).join('.') + '.';
    expectStatus(await request('auth/session', unsigned, 'POST'), 401);
    expectStatus(await request('businesses', valid), 401);
    await session(valid); // All refused variants left the real ticket unconsumed.
  });
  await test('concurrent-ticket-redemption-has-one-winner', async () => {
    const value = await ticket(aliceUpstream);
    const results = await Promise.all([request('auth/session', value, 'POST'), request('auth/session', value, 'POST')]);
    assert.deepEqual(results.map(row => row.status).sort(), [200, 401]);
    const winner = remember(results.find(row => row.status === 200).body.token);
    expectStatus(await request('auth/logout', winner, 'POST'), 200);
    expectStatus(await request('businesses', winner), 401);
  });
  await test('client-role-scope-and-browser-input-refused', async () => {
    expectStatus(await request('auth/ticket', aliceUpstream, 'POST', { body: JSON.stringify({ subject: 'bob', roles: ['admin'] }) }), 400);
    expectStatus(await request('businesses?businessId=beta&role=admin', aliceSession), 400);
    expectStatus(await request('businesses', aliceSession, 'GET', { headers: { Origin: 'https://untrusted.invalid' } }), 403);
    expectStatus(await request('businesses/alpha/test', bobSession, 'GET', { headers: { 'X-Business-ID': 'alpha', 'X-Role': 'admin' } }), 404);
    expectStatus(await request('businesses/alpha%27/test', aliceSession), 400);
  });
  await test('grant-revocation-current-reads-and-pending-sync', async () => {
    pending = await ticket(aliceUpstream);
    assert.deepEqual(JSON.parse(operator('revoke-grant', 'alice', 'alpha', 'test')), { monitoring: 'applied', upstream: 'pending' });
    expectStatus(await request('businesses/alpha/test', aliceSession), 404);
    assert.deepEqual(expectStatus(await request('businesses', aliceSession), 200).businesses, []);
    expectStatus(await request('auth/session', pending, 'POST'), 403);
    const refusal = expectStatus(await request('auth/ticket', aliceUpstream, 'POST'), 403);
    assert.equal(refusal.error, 'upstream_revocation_pending');
    expectStatus(await request('businesses/beta/test', bobSession), 200);
  });
  await test('monitor-sigkill-restores-session-and-revocation', async () => {
    await children.stop(monitor, 'SIGKILL');
    monitor = await startMonitor();
    expectStatus(await request('businesses/beta/test', bobSession), 200);
    expectStatus(await request('businesses/alpha/test', aliceSession), 404);
    expectStatus(await request('auth/ticket', aliceUpstream, 'POST'), 403);
    operator('disable', 'alice');
    expectStatus(await request('businesses', aliceSession), 401);
    expectStatus(await request('auth/ticket', aliceUpstream, 'POST'), 403);
    const db = new DatabaseSync('identity.sqlite');
    try { assert.equal(db.prepare('SELECT state FROM revocation_jobs WHERE subject=?').get('alice').state, 'pending'); }
    finally { db.close(); }
  });
  await test('workerd-sigkill-existing-monitor-session-survives', async () => {
    api[Symbol.dispose](); api = undefined;
    await children.stop(upstream, 'SIGKILL');
    const started = Date.now();
    expectStatus(await request('businesses/beta/test', bobSession), 200);
    report.outageReadMs = Date.now() - started;
    expectStatus(await request('auth/ticket', bobUpstream, 'POST'), 503);
    // The independent API can also restart with upstream still unavailable.
    await children.stop(monitor, 'SIGKILL'); monitor = await startMonitor();
    expectStatus(await request('businesses/beta/test', bobSession), 200);
  });
  await test('audit-failure-refuses-read-and-secret-free-evidence', async () => {
    const db = new DatabaseSync('identity.sqlite');
    try {
      db.exec("CREATE TRIGGER audit_failure BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'audit unavailable'); END");
      try { expectStatus(await request('businesses/beta/test', bobSession), 503); }
      finally { db.exec('DROP TRIGGER audit_failure'); }
      expectStatus(await request('businesses/beta/test', bobSession), 200);
      operator('disable', 'bob');
      expectStatus(await request('businesses', bobSession), 401);
      const counts = db.prepare('SELECT action,count(*) AS count FROM audit GROUP BY action ORDER BY action').all();
      assert.ok(counts.some(row => row.action === 'business.read.denied' && row.count >= 4));
      assert.equal(db.prepare('SELECT count(*) AS n FROM revocation_jobs WHERE state=?').get('pending').n, 2);
      report.audit = counts;
      const records = JSON.stringify(['tickets', 'sessions', 'audit', 'revocation_jobs'].map(table => db.prepare(`SELECT * FROM ${table}`).all()));
      const logs = children.children.map(entry => entry.log).join('\n');
      for (const secret of secrets) { assert.ok(!records.includes(secret), 'No raw credentials in authorization storage'); assert.ok(!logs.includes(secret), 'No raw credentials in process logs'); }
      assert.ok(!logs.includes(privatePem), 'No signing key in logs');
      report.secretScan = { credentialsChecked: secrets.length, findings: 0 };
    } finally { db.close(); }
  });
  report.passed = true;
} catch (error) {
  // Assertions contain only status/fixture metadata, never response payloads with credentials.
  report.error = { name: error.name, message: error.message };
  process.exitCode = 1;
} finally {
  try { api?.[Symbol.dispose](); } catch {}
  await children.close();
  for (const [index, entry] of children.children.entries()) await writeFile(`identity-${index}-${entry.name}.log`, entry.log, { mode: 0o600 });
  report.endedAt = new Date().toISOString();
  report.fixture = 'synthetic users and business metadata; no monitoring samples or production credentials';
  report.sourceHashes = manifest.identitySourceHashes;
  const output = JSON.stringify(report, null, 2) + '\n';
  assert.ok(!secrets.some(secret => output.includes(secret)), 'Report credential scan failed');
  await writeFile('identity-result.json', output);
  process.stdout.write(output);
}
