import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {generateKeyPairSync, createHash, sign} from 'node:crypto';
import {chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {assertInventory, checkPinnedSource, deploymentFiles, guardedServer, targetDeployment} from '../scripts/release/e025/build.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function fixture(t) {
  const dir = realpathSync(mkdtempSync(resolve(tmpdir(), 'mily-e025-package-')));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  return dir;
}

test('E025 reads only one private IPv4 and host fingerprint record and rejects symlinks', t => {
  const dir = fixture(t);
  const path = resolve(dir, 'target');
  const pin = 'SHA256:' + 'A'.repeat(43);
  const record = '1.1.1.1 ' + pin;
  const read = () => execFileSync('python3', ['-I', '-B', 'scripts/release/e025/target.py', path],
    {encoding:'utf8', stdio:['ignore','pipe','pipe']});
  assert.throws(read, /invalid E025 target/);
  writeFileSync(path, record + '\n', {mode:0o600});
  assert.equal(read(), record + '\n');
  chmodSync(path, 0o644);
  assert.throws(read, /invalid E025 target/);
  chmodSync(path, 0o600);
  for (const value of ['127.0.0.1 ' + pin, '::1 ' + pin, record + '\n' + record, '1.1.1.1 bad', record + ';true']) {
    writeFileSync(path, value);
    assert.throws(read, /invalid E025 target/);
  }
  writeFileSync(resolve(dir, 'other'), record, {mode:0o600});
  unlinkSync(path);
  symlinkSync(resolve(dir, 'other'), path);
  assert.throws(read, /invalid E025 target/);
});

test('E025 embeds exactly one IPv4 in the signed deployment DNS check', () => {
  const source = deploymentFiles(resolve('deploy/e025')).get('deploy.py').toString();
  assert.match(targetDeployment(source, '192.0.2.1'), /addresses == \{'192\.0\.2\.1'\}/);
  for (const [value, ip] of [[source, "1.1.1.1'"], [source, '::1'], ['', '192.0.2.1'], [source.repeat(2), '192.0.2.1']]) {
    assert.throws(() => targetDeployment(value, ip), /Invalid E025/);
  }
});

test('E025 accepts only the previously approved E024 signer, release and file manifest together', () => {
  const source = {
    manifest:{releaseId:'e024-a3973327e68936685c942f8c'},
    signerFingerprintSha256DER:'37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160',
    checksumManifestSha256:'9a52b0b570572fa7bc21b8eb592815043d56a02c542bca67bf8fa3c5cf512826',
  };
  checkPinnedSource(source);
  assert.throws(() => checkPinnedSource({...source, signerFingerprintSha256DER:hash('new key')}), /public key/);
  assert.throws(() => checkPinnedSource({...source, manifest:{releaseId:'e024-other'}}), /approved/);
  assert.throws(() => checkPinnedSource({...source, checksumManifestSha256:hash('other release')}), /inventory/);
});

test('E025 refuses changed import layout, double injection and ambiguous HTTPS entry points', () => {
  const original = 'import { createServer } from "node:https";\n';
  const transformed = guardedServer(original + 'createServer(opts, route);\n');
  assert.equal(transformed, 'import { createServer } from "./https-guard.mjs";\ncreateServer(opts, route);\n');
  for (const value of [transformed, original.repeat(2), '// ' + original, 'import https from "node:https";']) {
    assert.throws(() => guardedServer(value), /Unexpected HTTPS import/);
  }
});

test('E025 never bundles local credentials or caches, and refuses links and private keys in allowed files', t => {
  const dir = fixture(t);
  const allowed = ['certificates.py','deploy.py','launch.py','migrate.py','https-guard.mjs',
    'mily-platform-e025.service','mily-platform-e025-tls.service','mily-platform-e025-tls.timer'];
  for (const name of [...allowed, '.env', 'private.pem', 'old.py']) writeFileSync(resolve(dir, name), name);
  mkdirSync(resolve(dir, '__pycache__'));
  writeFileSync(resolve(dir, '__pycache__', 'other.pyc'), 'cache');
  assert.deepEqual([...deploymentFiles(dir).keys()].sort(), allowed.sort());
  const path = resolve(dir, 'launch.py');
  writeFileSync(path, '-----BEGIN EC PRIVATE KEY-----\n');
  assert.throws(() => deploymentFiles(dir), /private key/);
  unlinkSync(path);
  symlinkSync(resolve(dir, '.env'), path);
  assert.throws(() => deploymentFiles(dir), /Regular file/);
});

test('E025 refuses mutated or added release files before signing', t => {
  const dir = fixture(t);
  const expected = {'deploy.py':hash('approved')};
  writeFileSync(resolve(dir,'deploy.py'), 'approved');
  assertInventory(dir, expected);
  writeFileSync(resolve(dir,'deploy.py'), 'mutated');
  assert.throws(() => assertInventory(dir, expected), /checksum/);
  writeFileSync(resolve(dir,'other'), 'extra');
  assert.throws(() => assertInventory(dir, expected), /inventory/);
});

test('E025 tar verification rejects non-executable runtimes, corrupt bytes and unexpected members', t => {
  const dir = fixture(t);
  const kit = resolve(dir,'E025');
  const binary = resolve(kit,'bin/node');
  mkdirSync(resolve(kit,'bin'), {recursive:true});
  const sums = hash('runtime bytes') + '  bin/node\n';
  const {privateKey} = generateKeyPairSync('ed25519');
  writeFileSync(binary,'runtime bytes');
  writeFileSync(resolve(kit,'SHA256SUMS'), sums);
  writeFileSync(resolve(kit,'SHA256SUMS.sig'), sign(null,Buffer.from(sums),privateKey));
  for (const path of [kit, resolve(kit,'bin'), binary]) chmodSync(path, 0o755);
  for (const path of ['SHA256SUMS','SHA256SUMS.sig']) chmodSync(resolve(kit, path), 0o644);
  let n = 0;
  const verify = () => {
    const archive = resolve(dir, 'archive-' + (++n) + '.tar.gz');
    execFileSync('python3',['scripts/release/archive.py',dir,'E025',archive]);
    execFileSync('python3',['scripts/release/e025/check-archive.py',kit,archive], {stdio:'pipe'});
  };
  verify();
  chmodSync(binary,0o644);
  assert.throws(verify, /Unexpected mode/);
  chmodSync(binary,0o755);
  writeFileSync(binary,'corrupt runtime');
  assert.throws(verify, /checksum mismatch/);
  writeFileSync(binary,'runtime bytes');
  writeFileSync(resolve(kit,'unexpected'),'extra');
  assert.throws(verify, /Unlisted/);
});
