import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {createLoopbackServer, createServer, validateCertificate} from '../deploy/e025/https-guard.mjs';

const host = 'mily.midimily.com';
const origin = 'https://' + host + ':8447';
const site = {origin, port: 8447, kernelPort: 3011, listenHost: '127.0.0.1'};
const dirFor = t => {
  const dir = mkdtempSync(resolve(tmpdir(), 'mily-e025-https-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
};
function material(t, san = host, isCA = false) {
  const root = dirFor(t), key = resolve(root, 'key'), cert = resolve(root, 'cert');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256',
    '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=' + host,
    '-addext', 'basicConstraints=critical,CA:' + (isCA ? 'TRUE' : 'FALSE'),
    ...(san ? ['-addext', 'subjectAltName=DNS:' + san] : [])], {stdio: 'ignore', timeout: 10_000});
  return {key: readFileSync(key), cert: readFileSync(cert)};
}
function fixture(t, pair, options = {}) {
  const directory = dirFor(t), prev = process.cwd(), handled = [];
  const endpoint = options.site ?? site;
  writeFileSync(resolve(directory, 'config.json'), JSON.stringify(endpoint));
  for (const [item, data] of Object.entries(pair)) writeFileSync(resolve(directory, 'tls-' + item + '.pem'), data);
  process.chdir(directory);
  try {
    const server = (options.factory ?? createLoopbackServer)(pair, (req, res) => {
      handled.push(req.url);
      res.writeHead(options.status ?? 200);
      res.end();
    });
    t.after(() => server.close());
    return {directory, server, handled};
  } finally { process.chdir(prev); }
}

// Exercise the HTTPS factory's dispatch and audit boundary without binding any
// network interface in the offline base suite. Application login is tested separately.
function dispatch(server, {url = '/', method = 'GET', address = '192.0.2.1', headers = {}, duplicates = {}} = {}) {
  const res = new EventEmitter();
  res.writeHead = (status, extra) => { res.statusCode = status; res.extra = extra; };
  res.end = () => res.emit('finish');
  const all = {host: host + ':8447', ...headers};
  const headersDistinct = {...Object.fromEntries(Object.entries(all).map(([k, v]) => [k, [v]])), ...duplicates};
  server.emit('request', {method, url, socket: {servername: host, remoteAddress: address}, headers: all, headersDistinct}, res);
  return res;
}
const login = {url: '/monitor/api/login', method: 'POST', headers: {origin,
  'sec-fetch-site': 'same-origin', 'x-mily-request': 'monitor', 'content-length': '103', 'content-type': 'application/json'}};

test('E025 accepts a DNS SAN or single-label wildcard, rejects CN-only, wrong key, CA and invalid dates', t => {
  const pair = material(t);
  const life = validateCertificate(pair);
  assert.doesNotThrow(() => validateCertificate(material(t, '*.midimily.com')));
  for (const invalid of [material(t, ''), material(t, 'wrong.midimily.com'), material(t, 'm*.midimily.com'), material(t, host, true)])
    assert.throws(() => validateCertificate(invalid), /DNS name/);
  assert.throws(() => validateCertificate({...pair, key: material(t).key}), /private key mismatch/);
  assert.throws(() => validateCertificate(pair, life.from - 1), /validity/);
  assert.throws(() => validateCertificate(pair, life.until), /validity/);
});

test('public and isolated listeners refuse swapped binds, other ports and a mismatched site', t => {
  const pair = material(t), pub = {...site, listenHost: '0.0.0.0'};
  assert.throws(() => fixture(t, pair, {factory: createServer}), /endpoint/);
  for (const changes of [{port: 8448}, {kernelPort: 8447}, {origin: 'https://' + host}, {origin: origin + '/'}])
    assert.throws(() => fixture(t, pair, {factory: createServer, site: {...pub, ...changes}}), /endpoint/);
  const external = fixture(t, pair, {factory: createServer, site: pub}).server;
  assert.throws(() => external.listen(8447, '127.0.0.1'), /address/);
  assert.throws(() => external.listen(8448, '0.0.0.0'), /address/);
  const isolated = fixture(t, pair).server;
  assert.throws(() => isolated.listen(8447, '0.0.0.0'), /address/);
});

test('E025 rejects ambiguous authority, wrong origin and oversized bodies before dispatching; forwards collector and same-origin API', t => {
  const {server, handled} = fixture(t, material(t));
  assert.equal(dispatch(server, {headers:{host}}).statusCode, 421);
  assert.equal(dispatch(server, {duplicates: {host: [host + ':8447', host]}}).statusCode, 421);
  assert.equal(dispatch(server, {...login, headers:{...login.headers, origin:'https://' + host}}).statusCode, 403);
  assert.equal(dispatch(server, {...login, duplicates:{origin:[origin, origin]}}).statusCode, 403);
  assert.equal(dispatch(server, {...login, headers:{...login.headers, 'content-length':'513'}}).statusCode, 400);
  assert.equal(dispatch(server, {headers:{'transfer-encoding':'chunked'}}).statusCode, 400);
  assert.equal(dispatch(server, {method:'PUT'}).statusCode, 405);
  assert.equal(dispatch(server, {method:'POST', url:'/collector/v1/host', headers:{'content-length':'4097'}}).statusCode, 400);
  assert.deepEqual(handled, []);
  dispatch(server);
  dispatch(server, {method:'POST', url:'/collector/v1/host', headers:{'content-length':'4096'}});
  dispatch(server, {method:'POST', url:'/collector/v1/application', headers:{'content-length':'32'}});
  dispatch(server, login);
  assert.deepEqual(handled, ['/', '/collector/v1/host', '/collector/v1/application', '/monitor/api/login']);
});

test('per-client login cap ignores forged forwarded headers and leaves other clients and existing sessions available', t => {
  const {server, directory} = fixture(t, material(t));
  for (let i = 0; i < 5; i++) assert.equal(dispatch(server, login).statusCode, 200);
  const blocked = dispatch(server, {...login, headers:{...login.headers, 'x-forwarded-for':'198.51.100.24', cookie:'do-not-log-me'}});
  assert.equal(blocked.statusCode, 429);
  assert.equal(blocked.extra['Retry-After'], '60');
  assert.equal(dispatch(server, {...login, address:'198.51.100.24'}).statusCode, 200);
  assert.equal(dispatch(server, {url:'/monitor/api/session'}).statusCode, 200);
  const log = resolve(directory, 'https-audit.jsonl');
  const entries = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(entries.filter(e => e.event === 'login_success').length, 6);
  assert.ok(entries.some(e => e.event === 'login_failure' && e.status === 429));
  assert.doesNotMatch(JSON.stringify(entries), /do-not-log-me|198\.51\.100|192\.0\.2|x-forwarded-for|cookie/i);
  assert.equal(statSync(log).mode & 0o077, 0);
});

test('login failure audit is bounded, rotates private files and refuses symlink writes', t => {
  const {server, directory} = fixture(t, material(t), {status:401});
  const log = resolve(directory, 'https-audit.jsonl');
  writeFileSync(log, Buffer.alloc(512 * 1024), {mode:0o600});
  for (let i = 0; i < 90; i++) dispatch(server, login);
  assert.equal(readFileSync(log, 'utf8').trim().split('\n').length, 60);
  assert.equal(statSync(log + '.1').size, 512 * 1024);
  const other = fixture(t, material(t));
  const target = resolve(other.directory, 'private');
  writeFileSync(target, 'unchanged', {mode:0o600});
  symlinkSync(target, resolve(other.directory, 'https-audit.jsonl'));
  dispatch(other.server, login);
  assert.equal(readFileSync(target, 'utf8'), 'unchanged');
});

test('scheduled TLS reload keeps the current context on inconsistent publication, switches on a matching pair and rejects expired traffic', t => {
  const first = material(t), next = material(t);
  const {until} = validateCertificate(next);
  t.mock.timers.enable({apis:['setInterval', 'Date'], now:Date.now()});
  const {server, directory} = fixture(t, first);
  const updates = t.mock.method(server, 'setSecureContext');
  writeFileSync(resolve(directory, 'tls-cert.pem'), next.cert);
  t.mock.timers.tick(60_000);
  assert.equal(updates.mock.callCount(), 0);
  assert.equal(dispatch(server).statusCode, 200);
  writeFileSync(resolve(directory, 'tls-key.pem'), next.key);
  t.mock.timers.tick(60_000);
  assert.equal(updates.mock.callCount(), 1);
  assert.deepEqual(updates.mock.calls[0].arguments[0].cert, next.cert);
  assert.equal(dispatch(server).statusCode, 200);
  const audit = readFileSync(resolve(directory, 'https-audit.jsonl'), 'utf8');
  assert.match(audit, /tls_reload_failed/);
  assert.match(audit, /tls_reloaded/);
  t.mock.timers.setTime(until + 1);
  assert.equal(dispatch(server).statusCode, 503);
});
