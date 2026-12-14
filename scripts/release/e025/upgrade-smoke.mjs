// Run with .local/p0/toolchain/node_modules/node/bin/node. This test only binds
// loopback. It never launches the packaged Linux binaries or touches live data.
import {strict as assert} from 'node:assert';
import {execFileSync, spawn} from 'node:child_process';
import {createHash, randomBytes, verify} from 'node:crypto';
import {once} from 'node:events';
import {constants, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync,
  readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {request} from 'node:https';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {hash, read, verifyRelease} from '../../../p0/alpha/release.mjs';
import {verifyRefreshInput} from '../prebuilt/inputs.mjs';
import {checkPinnedSource, guardedServer} from './build.mjs';

process.umask(0o077);
const root = fileURLToPath(new URL('../../../', import.meta.url));
const base = resolve(root, 'artifacts/e024-prebuilt/mily-os-platform_0.1.0-alpha.1-test.e024_linux_amd64');
const candidate = resolve(root, process.argv[2] ?? 'artifacts/e025-direct/E025');
const packaged = existsSync(candidate);
assert(packaged || !process.argv[2], 'E025 package required');
const source = verifyRefreshInput(base, resolve(base, '../test-signing-public.pem'));
checkPinnedSource(source);
const tools = resolve(root, '.local/p0/toolchain/node_modules');
const host = '127.0.0.1', name = 'mily.midimily.com';
const origin = 'https://' + name + ':8447';
const save = (path, value) => writeFileSync(path, JSON.stringify(value) + '\n');
const migration = resolve(packaged ? candidate : resolve(root, 'deploy/e025'), 'migrate.py');

function prepareApp(release) {
  const app = resolve(release, 'app');
  const manifest = verifyRelease(resolve(packaged ? candidate : base, 'app'));
  if (packaged) {
    const sums = readFileSync(resolve(candidate, 'SHA256SUMS'));
    assert(verify(null, sums, readFileSync(resolve(base, '../test-signing-public.pem')),
      readFileSync(resolve(candidate, 'SHA256SUMS.sig'))), 'Untrusted E025 inventory');
    const entries = new Set(sums.toString().split('\n'));
    for (const file of ['app/release.json', 'migrate.py'])
      assert(entries.has(hash(resolve(candidate, file)) + '  ' + file), 'E025 digest mismatch');
  }
  cpSync(resolve(packaged ? candidate : base, 'app'), app, {recursive: true});
  const server = resolve(app, 'server.mjs'), guard = resolve(app, 'https-guard.mjs');
  const expected = guardedServer(readFileSync(resolve(base, 'app/server.mjs'), 'utf8'));
  if (packaged) assert(readFileSync(server, 'utf8') === expected, 'Unexpected packaged server');
  else copyFileSync(resolve(root, 'deploy/e025/https-guard.mjs'), guard);
  // Only the disposable copy imports the isolated loopback factory.
  const local = expected.replace('import { createServer } from "./https-guard.mjs";',
    'import { createLoopbackServer as createServer } from "./https-guard.mjs";');
  assert(local !== expected);
  writeFileSync(server, local);
  manifest.files['server.mjs'] = hash(server);
  manifest.files['https-guard.mjs'] = hash(guard);
  manifest.buildId = 'smoke-e025-' + createHash('sha256').update(JSON.stringify(manifest.files)).digest('hex').slice(0, 16);
  save(resolve(app, 'release.json'), manifest);
  verifyRelease(app);
}

function runtimes(release) {
  mkdirSync(resolve(release, 'bin'), {recursive: true});
  const bins = {};
  for (const file of ['node', 'workerd']) {
    // The application requires real runtime paths. Use local copy-on-write clones.
    bins[file] = resolve(release, 'bin', file);
    copyFileSync(resolve(tools, file, 'bin', file), bins[file], constants.COPYFILE_FICLONE);
  }
  return bins;
}

function tls(dir, hostname, kind) {
  mkdirSync(dir);
  const key = resolve(dir, 'tls-key.pem'), cert = resolve(dir, 'tls-cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-keyout', key, '-out', cert, '-subj', '/CN=' + hostname, '-addext',
    'subjectAltName=' + kind + ':' + hostname, '-addext', 'basicConstraints=critical,CA:FALSE'],
    {stdio: 'ignore', timeout: 15000});
  return {key, cert, ca: readFileSync(cert)};
}

function transfer(paths, reverse, busy = false) {
  const code = String.raw`
import importlib.util, sqlite3, sys
from pathlib import Path
spec = importlib.util.spec_from_file_location("migration", sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
try:
    if sys.argv[7] == 'true':
        with m.stopped(Path(sys.argv[2]) / 'instance'):
            raise RuntimeError('Unexpected migration lock while running')
    else:
        m.transfer(*map(Path, sys.argv[2:6]), reverse=sys.argv[6] == 'true')
except sqlite3.OperationalError as exc:
    if sys.argv[7] != 'true' or 'locked' not in str(exc):
        raise
    print('busy')
`;
  const text = execFileSync('python3', ['-B', '-c', code, migration, ...paths, String(reverse),
    String(busy)], {encoding: 'utf8', timeout: 20000}).trim();
  if (busy) return assert.equal(text, 'busy');
  assert.equal(JSON.parse(text).migration, reverse ? 'e025-to-e024' : 'e024-to-e025');
}

function sessions(instance, count) {
  const db = new DatabaseSync(resolve(instance, 'identity.sqlite'), {readOnly: true});
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM sessions').get().n, count);
    assert.equal(db.prepare('SELECT count(*) AS n FROM sessions WHERE revoked=0').get().n, 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM tickets WHERE consumed=0').get().n, 0);
  } finally { db.close(); }
}

async function exercise(instance, ca, account, priorCookies, whileLive) {
  const cfg = read(resolve(instance, 'config.json'));
  const site = new URL(cfg.origin);
  assert.equal(cfg.listenHost, host);
  const {current} = read(resolve(instance, 'current.json'));
  const child = spawn(cfg.node, [resolve(current, 'cli.mjs'), 'serve', instance],
    {cwd: instance, stdio: ['ignore', 'pipe', 'ignore']});
  try {
    const ready = await new Promise((ok, fail) => {
      const timeout = setTimeout(() => fail(Error('Application readiness timeout')), 23000);
      child.once('error', fail);
      child.once('exit', () => { clearTimeout(timeout); fail(Error('Application stopped before ready')); });
      let output = '';
      child.stdout.on('data', chunk => {
        output += chunk;
        if (output.includes('\n')) { clearTimeout(timeout); ok(output.split('\n')[0]); }
      });
    });
    const result = JSON.parse(ready);
    assert.equal(result.origin, cfg.origin);
    assert.equal(result.identityAvailable, true);
    const ask = (path, headers = {}, body) => new Promise((ok, fail) => {
      const message = body && JSON.stringify(body);
      const req = request({hostname: host, port: cfg.port, servername: cfg.port === 8447 ? name : '',
        path, ca, agent: false, method: message ? 'POST' : 'GET', timeout: 7000,
        headers: {host: site.host, 'sec-fetch-site': 'same-origin', 'x-mily-request': 'monitor',
          ...(message && {origin: cfg.origin, 'content-type': 'application/json',
            'content-length': Buffer.byteLength(message)}), ...headers}}, res => {
        if (!res.socket.authorized) return fail(Error('TLS verification failed'));
        let data = '';
        res.on('error', fail);
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => ok({status: res.statusCode, data, headers: res.headers}));
      });
      req.on('timeout', () => req.destroy(Error('HTTPS timeout')));
      req.on('error', fail);
      req.end(message);
    });
    const businesses = '/monitor/api/businesses', login = '/monitor/api/login';
    assert.equal((await ask('/')).status, 200);
    if (cfg.port === 8447) {
      assert.equal((await ask('/', {host: name})).status, 421);
      assert.equal((await ask(login, {origin: 'https://' + name}, account)).status, 403);
    }
    for (const cookie of priorCookies) assert.equal((await ask(businesses, {cookie})).status, 401);
    const session = await ask(login, {}, account);
    assert.equal(session.status, 200);
    const cookie = session.headers['set-cookie'][0].split(';')[0];
    const access = await ask(businesses, {cookie});
    assert.equal(access.status, 200);
    assert.deepEqual(JSON.parse(access.data).businesses.map(b => b.id), ['synthetic']);
    whileLive?.();
    console.log(JSON.stringify({origin: cfg.origin, identityAvailable: true, verifiedTLS: true,
      login: session.status, scopedRead: access.status, staleCookiesRejected: priorCookies.length}));
    return cookie;
  } finally {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'exit');
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 9000);
      try { assert.equal((await stopped)[0], 0); } finally { clearTimeout(timer); }
    }
  }
}

async function probe(port) {
  const server = createServer();
  server.listen({host, port, exclusive: true});
  await once(server, 'listening');
  const bound = server.address().port;
  await new Promise(done => server.close(done));
  return bound;
}
await probe(8447);
await probe(3011);
// A user's SSH tunnel may already hold 8448. Never close or use that listener.
const oldPort = await probe(8448).catch(error => {
  if (error.code !== 'EADDRINUSE') throw error;
  return probe(0);
});
const tmp = realpathSync(mkdtempSync(resolve(root, '.local/e025-upgrade-')));
try {
  const old = resolve(tmp, 'e024/current'), next = resolve(tmp, 'e025');
  const prior = resolve(old, 'versions', source.manifest.releaseId), release = resolve(tmp, 'release');
  const oldInstance = resolve(old, 'instance'), nextInstance = resolve(next, 'instance');
  const paths = [old, next, release, resolve(tmp, 'tls')];
  mkdirSync(next);
  const config = {origin: 'https://' + host + ':8448', listenHost: host, port: 8448,
    kernelPort: 3011, ...runtimes(prior)};
  runtimes(release);
  cpSync(resolve(base, 'app'), resolve(prior, 'app'), {recursive: true});
  prepareApp(release);
  save(resolve(old, 'active.json'), {releaseId: source.manifest.releaseId});
  const before = tls(resolve(tmp, 'loopback'), host, 'IP'), after = tls(paths[3], name, 'DNS');
  const {initialize} = await import(resolve(prior, 'app/cli.mjs'));
  const {hashPassword} = await import(resolve(prior, 'app/password.mjs'));
  const username = 'operator';
  const account = {username, passwordHash: Buffer.from(await hashPassword(username,
    randomBytes(24).toString('hex'))).toString('hex')};
  const init = await initialize(resolve(prior, 'app'), oldInstance, config, {accounts: [account],
    businesses: [{id: 'synthetic', environment: 'test', name: 'test'}],
    grants: [{subject: username, businessId: 'synthetic', environment: 'test'}]}, before.key, before.cert);
  assert(init.initialized);
  const oldConfig = resolve(oldInstance, 'config.json');
  const localOld = {...config, port: oldPort, origin: 'https://' + host + ':' + oldPort};
  save(oldConfig, localOld);
  const original = await exercise(oldInstance, before.ca, account, [], () => transfer(paths, false, true));
  save(oldConfig, config);
  assert(!existsSync(nextInstance));
  transfer(paths, false);
  sessions(nextInstance, 1);
  const path = resolve(nextInstance, 'config.json'), deployed = read(path);
  assert.deepEqual(deployed, {origin, listenHost: '0.0.0.0', port: 8447, kernelPort: 3011,
    node: resolve(release, 'bin/node'), workerd: resolve(release, 'bin/workerd')});
  save(path, {...deployed, listenHost: host});
  const upgraded = await exercise(nextInstance, after.ca, account, [original]);
  // Restore the migration's expected configuration while the service is stopped.
  save(path, deployed);
  transfer(paths, true);
  sessions(oldInstance, 2);
  assert.deepEqual(read(oldConfig), config);
  save(oldConfig, localOld);
  await exercise(oldInstance, before.ca, account, [original, upgraded]);
  console.log(JSON.stringify({upgradeAndRollback: 'passed', source: packaged ? 'package' : 'staging',
    platform: process.platform, bind: host, busyMigrationRefused: true, capacityValidated: false}));
} finally {
  rmSync(tmp, {recursive: true, force: true});
}
