import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { randomBytes, randomUUID, generateKeyPairSync } from 'node:crypto';
import { platform, arch, release } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { newWebSocketRpcSession } from 'capnweb';
import { SignJWT } from 'jose';
import { Processes } from '../identity/processes.mjs';
import { IdentityStore } from '../identity/store.mjs';
import { revocationClient } from '../identity/revocation-client.mjs';

process.umask(0o077);
const manifest = JSON.parse(await readFile('manifest.json', 'utf8'));
const binary = process.env.P0_WORKERD;
assert.ok(binary);
const report = { kind: 'session-revocation-integration', baseline: manifest.baseline, patchHashes: manifest.patchHashes,
  sourceHashes: manifest.sourceHashes, environment: { platform: platform(), arch: arch(), release: release(), node: process.version },
  workerd: execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim(), startedAt: new Date().toISOString(), tests: [], passed: false };
const children = new Processes();
const stubs = [], servers = [], secrets = [];
const remember = value => { assert.ok(typeof value === 'string' && value.length > 20, 'Expected credential'); secrets.push(value); return value; };
const keep = stub => { stubs.push(stub); return stub; };
const operator = (...args) => execFileSync(process.execPath, ['identity-manage.mjs', ...args], { encoding: 'utf8', timeout: 10000 });
// The parent also serves the fault proxy; it must stay responsive while the worker runs.
const sync = async () => JSON.parse((await promisify(execFile)(process.execPath,
  ['identity-sync.mjs', '--once'], { encoding: 'utf8', timeout: 15000 })).stdout);
const local = fn => { const store = new IdentityStore('identity.sqlite'); try { return fn(store); } finally { store.close(); } };
const key = remember(randomBytes(32).toString('hex'));
const passwords = { alice: new Uint8Array(randomBytes(32)), bob: new Uint8Array(randomBytes(32)) };
let upstream, monitor, alice, bob, aliceToken, bobToken, aliceMonitor, bobMonitor, workspace, originalJob, freshToken;
const test = async (name, fn) => {
  const started = Date.now();
  try { await fn(); if (children.interrupted) throw new Error('Interrupted'); report.tests.push({ name, status: 'passed', durationMs: Date.now() - started }); }
  catch (error) { report.tests.push({ name, status: 'failed' }); throw error; }
};
const open = () => keep(newWebSocketRpcSession(upstream.origin.replace('http:', 'ws:') + '/api'));
const send = job => revocationClient(upstream.origins.control, key)(job);
async function configure(controlOrigin = upstream.origins.control) {
  await writeFile('identity-config.json', JSON.stringify({ upstreamOrigin: upstream.origin, controlOrigin }));
}
async function startUpstream() {
  upstream = await children.start('workerd', binary, ['serve', '--experimental', '--socket-addr=http=127.0.0.1:0',
    '--socket-addr=contracts=127.0.0.1:0', '--socket-addr=control=127.0.0.1:0', '--control-fd=3', 'workshop.capnp'], true);
  assert.ok(upstream.origins.control); await configure();
}
const startMonitor = () => children.start('monitor', process.execPath, ['identity-server.mjs']);
async function request(path, token, method = 'GET', expected = 200) {
  const response = await fetch(monitor.origin + '/monitor/v1/' + path, { method, headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) });
  assert.equal(response.status, expected, `HTTP ${path}`);
  return response.json();
}
async function monitorSession(token) {
  const ticket = remember((await request('auth/ticket', token, 'POST')).ticket);
  return remember((await request('auth/session', ticket, 'POST')).token);
}
async function refused(fn) {
  let timer;
  try {
    await assert.rejects(Promise.race([Promise.resolve().then(fn), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('TEST_TIMEOUT')), 5000); })]),
      error => error.message !== 'TEST_TIMEOUT', 'Expected actual refusal, not a timeout');
  } finally { clearTimeout(timer); }
}
async function proxy(handler) {
  const server = createServer(handler); servers.push(server);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}

try {
  await test('patched-real-login-workspace-and-monitoring-session', async () => {
    await writeFile('revocation-key.txt', key, { mode: 0o600 });
    const keys = generateKeyPairSync('ed25519');
    await writeFile('identity-private.pem', keys.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    await writeFile('identity-public.pem', keys.publicKey.export({ type: 'spki', format: 'pem' }));
    await startUpstream();
    const a = open(), b = open();
    aliceToken = remember(await a.createAccount('alice', 'P0 Alice', passwords.alice));
    bobToken = remember(await b.createAccount('bob', 'P0 Bob', passwords.bob));
    alice = keep(await a.authenticate(aliceToken)); bob = keep(await b.authenticate(bobToken));
    workspace = keep(await alice.newWorkspace()); await workspace.setTitle('P0 revocable workspace');
    assert.ok((await workspace.getMetadata()).id);
    await writeFile('identity-fixtures.json', JSON.stringify({ subjects: ['alice', 'bob'], businesses: [
      { id: 'alpha', environment: 'test', name: 'Alpha synthetic' }, { id: 'beta', environment: 'test', name: 'Beta synthetic' }],
      grants: [{ subject: 'alice', businessId: 'alpha', environment: 'test' }, { subject: 'alice', businessId: 'beta', environment: 'test' },
        { subject: 'bob', businessId: 'beta', environment: 'test' }] }));
    operator('enroll'); monitor = await startMonitor();
    aliceMonitor = await monitorSession(aliceToken); bobMonitor = await monitorSession(bobToken);
    assert.equal((await request('businesses', aliceMonitor)).businesses.length, 2);
  });
  await test('private-control-refuses-public-user-forgery-and-batch-bypass', async () => {
    assert.equal((await fetch(upstream.origins.control + '/revoke', { method: 'POST' })).status, 401);
    assert.equal((await fetch(upstream.origins.control + '/revoke', { method: 'POST', headers: { Authorization: `Bearer ${aliceToken}` } })).status, 401);
    const fake = revocationClient(upstream.origins.control, randomBytes(32).toString('hex'));
    await assert.rejects(fake({ subject: 'alice', commandId: randomUUID(), revision: 1, operation: 'disable' }), /upstream_refused/);
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: 'mily-monitor-control', aud: 'mily-workshop-control', sub: 'alice', jti: randomUUID(),
      iat: now, exp: now + 30, revision: 1, operation: 'disable' };
    for (const patch of [{ aud: 'wrong' }, { iat: now - 31, exp: now - 1 }, { revision: '1' }, { roles: ['admin'] }]) {
      const credential = remember(await new SignJWT({ ...claims, ...patch })
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT', kid: 'p0-revocation-v1' }).sign(Buffer.from(key, 'hex')));
      assert.equal((await fetch(upstream.origins.control + '/revoke', { method: 'POST', headers: { Authorization: `Bearer ${credential}` } })).status, 403);
    }
    await refused(() => alice.applyMilyRevocation(randomUUID(), 1, 'disable'));
    const response = await fetch(upstream.origin + '/api', { method: 'POST', body: '[]' });
    assert.equal(response.status, 405);
    await refused(() => open().authenticateFromCfAccess());
    assert.equal((await alice.whoami()).id, 'alice');
  });
  await test('confirmed-revoke-invalidates-token-old-auth-and-workspace-stubs', async () => {
    operator('revoke-grant', 'alice', 'alpha', 'test');
    originalJob = local(store => store.pendingRevocations()[0]);
    await request('businesses/alpha/test', aliceMonitor, 'GET', 404);
    await request('auth/ticket', aliceToken, 'POST', 403);
    assert.equal((await sync()).confirmed, 1);
    await refused(() => workspace.getMetadata());
    await refused(() => workspace.setTitle('Must not be written'));
    await refused(() => alice.whoami());
    await refused(() => open().authenticate(aliceToken));
    assert.equal((await bob.whoami()).id, 'bob');
    const a = open(); freshToken = remember(await a.login('alice', passwords.alice));
    alice = keep(await a.authenticate(freshToken));
    const next = await monitorSession(freshToken);
    assert.deepEqual((await request('businesses', next)).businesses.map(row => row.id), ['beta']);
  });
  await test('duplicate-and-conflicting-commands-cannot-revoke-new-login', async () => {
    const receipt = await send(originalJob); assert.equal(receipt.status, 'applied');
    assert.equal((await alice.whoami()).id, 'alice');
    await assert.rejects(send({ ...originalJob, commandId: randomUUID() }), /upstream_refused/);
    assert.equal((await alice.whoami()).id, 'alice');
  });
  await test('lost-receipt-retries-after-worker-restart-without-deleting-fresh-session', async () => {
    operator('revoke-grant', 'alice', 'beta', 'test');
    const lost = await proxy(async (req, res) => {
      try {
        const response = await fetch(upstream.origins.control + '/revoke', { method: 'POST', headers: { Authorization: req.headers.authorization }, signal: AbortSignal.timeout(3000) });
        await response.arrayBuffer(); res.destroy(); // Apply upstream, lose only the acknowledgment.
      } catch { res.destroy(); }
    });
    await configure(lost);
    assert.equal((await sync()).deferred, 1);
    assert.equal(local(store => store.pendingRevocations().length), 0, 'Backoff is persisted');
    await refused(() => alice.whoami());
    const a = open(); freshToken = remember(await a.login('alice', passwords.alice)); alice = keep(await a.authenticate(freshToken));
    await request('auth/ticket', freshToken, 'POST', 403);
    await configure(); await delay(5200);
    assert.equal((await sync()).confirmed, 1, 'New synchronizer process retries durable work');
    assert.equal((await alice.whoami()).id, 'alice', 'Duplicate acknowledgment must not delete newly created session');
    assert.deepEqual((await request('businesses', await monitorSession(freshToken))).businesses, []);
  });
  await test('forged-receipt-does-not-clear-disable-and-real-confirmation-persists', async () => {
    operator('disable', 'alice');
    const fake = await proxy(async (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      const job = local(store => store.pendingRevocations()[0]);
      const now = Math.floor(Date.now() / 1000);
      // Valid signature, wrong subject: a signed receipt still cannot acknowledge another job.
      const receipt = await new SignJWT({ status: 'applied', sub: 'bob', jti: job.commandId, revision: job.revision, operation: job.operation })
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT', kid: 'p0-revocation-v1' })
        .setIssuer('mily-workshop-control').setAudience('mily-monitor-control').setIssuedAt(now).setExpirationTime(now + 30).sign(Buffer.from(key, 'hex'));
      res.end(JSON.stringify({ receipt }));
    });
    await configure(fake); assert.equal((await sync()).deferred, 1);
    await request('businesses', aliceMonitor, 'GET', 401);
    assert.equal((await alice.whoami()).id, 'alice', 'Unconfirmed command has not reached upstream');
    await configure(); await delay(5200); assert.equal((await sync()).confirmed, 1);
    await refused(() => alice.whoami());
    await refused(() => open().login('alice', passwords.alice));
    assert.equal((await bob.whoami()).id, 'bob');
  });
  await test('workerd-outage-keeps-local-revoke-durable-and-independent-api-available', async () => {
    await children.stop(upstream, 'SIGKILL');
    operator('revoke-grant', 'bob', 'beta', 'test');
    assert.equal((await sync()).deferred, 1);
    assert.deepEqual((await request('businesses', bobMonitor)).businesses, []);
    await request('auth/ticket', bobToken, 'POST', 503);
    await children.stop(monitor, 'SIGKILL'); monitor = await startMonitor();
    assert.deepEqual((await request('businesses', bobMonitor)).businesses, []);
    await startUpstream();
    await children.stop(monitor); monitor = await startMonitor();
    await delay(5200); assert.equal((await sync()).confirmed, 1);
    await refused(() => open().authenticate(bobToken));
    await refused(() => open().login('alice', passwords.alice));
  });
  await test('restart-retains-idempotence-audit-and-disabled-state', async () => {
    const b = open(); bobToken = remember(await b.login('bob', passwords.bob)); bob = keep(await b.authenticate(bobToken));
    assert.deepEqual((await request('businesses', await monitorSession(bobToken))).businesses, []);
    await assert.rejects(send(originalJob), /upstream_refused/, 'Older revision cannot change current disabled state');
    assert.equal((await bob.whoami()).id, 'bob');
    const db = new DatabaseSync('identity.sqlite');
    try {
      assert.equal(db.prepare('SELECT count(*) AS n FROM revocation_jobs').get().n, 0);
      assert.equal(db.prepare('SELECT count(*) AS n FROM revocation_receipts').get().n, 4);
      report.audit = db.prepare('SELECT action,count(*) AS count FROM audit GROUP BY action ORDER BY action').all();
      assert.equal(report.audit.find(row => row.action === 'revocation.confirm').count, 4);
      assert.equal(report.audit.find(row => row.action === 'revocation.retry').count, 3);
    } finally { db.close(); }
  });
  await test('credentials-absent-from-durable-jobs-receipts-and-process-logs', async () => {
    const db = new DatabaseSync('identity.sqlite');
    try {
      const records = JSON.stringify(['sessions', 'tickets', 'revocation_jobs', 'revocation_receipts', 'audit'].map(table => db.prepare(`SELECT * FROM ${table}`).all()));
      const logs = children.children.map(entry => entry.log).join('\n');
      for (const secret of secrets) { assert.ok(!records.includes(secret)); assert.ok(!logs.includes(secret)); }
      report.secretScan = { credentialsChecked: secrets.length, findings: 0 };
    } finally { db.close(); }
  });
  report.passed = true;
} catch (error) { report.error = { name: error.name, message: error.message }; process.exitCode = 1; }
finally {
  for (const stub of stubs.reverse()) try { stub[Symbol.dispose](); } catch {}
  for (const server of servers) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  await children.close();
  for (const [index, entry] of children.children.entries()) await writeFile(`revocation-${index}-${entry.name}.log`, entry.log, { mode: 0o600 });
  report.endedAt = new Date().toISOString();
  const output = JSON.stringify(report, null, 2) + '\n';
  assert.ok(!secrets.some(secret => output.includes(secret)), 'Report contains credential');
  await writeFile('revocation-result.json', output); process.stdout.write(output);
}
