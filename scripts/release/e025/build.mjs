import { chmodSync, constants, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { isIPv4 } from 'node:net';
import { demand, directory, inventory, json, privateFile, regular, sha } from '../../../deploy/test-kit/policy.mjs';
import { verifyRelease } from '../../../p0/alpha/release.mjs';
import { assertSourceHashes, sourcePath, verifyRefreshInput, verifySDKSubset } from '../prebuilt/inputs.mjs';

const script = fileURLToPath(import.meta.url);
const root = resolve(dirname(script), '../../..');
const version = '0.1.0-alpha.1-test.e025';
const archive = 'mily-os-platform_' + version + '_linux_amd64.tar.gz';
const signer = '37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160';
const base = 'e024-a3973327e68936685c942f8c';
const baseManifest = '9a52b0b570572fa7bc21b8eb592815043d56a02c542bca67bf8fa3c5cf512826';
const hash = data => createHash('sha256').update(data).digest('hex');
const read = path => readFileSync(regular(path));
const write = (path, data) => writeFileSync(path, data, {flag:'wx', mode:0o600});
const document = value => JSON.stringify(value, null, 2) + '\n';
const list = dir => inventory(dir).map(p => relative(dir, p)).sort();
const sorted = obj => Object.fromEntries(Object.entries(obj).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
const guard = 'https-guard.mjs';
const operations = ['certificates.py', 'deploy.py', 'migrate.py', 'launch.py',
  'mily-platform-e025.service', 'mily-platform-e025-tls.service', 'mily-platform-e025-tls.timer'];

// Use a fixed list, never a recursive copy of an operator's deployment directory.
export function deploymentFiles(dir) {
  directory(dir);
  return new Map([...operations, guard].map(name => {
    const data = read(resolve(dir, name));
    demand(data.length && !data.includes(0) && !/-----BEGIN [^\r\n]*PRIVATE KEY-----/.test(data.toString()),
      'Invalid deployment input or private key: ' + name);
    return [name, data];
  }));
}

// Pin a single address before signing. Never copy the Mac SSH settings into the package.
export function targetDeployment(source, ip) {
  const marker = '__E025_TARGET_IPV4__';
  demand(isIPv4(ip) && source.split(marker).length === 2, 'Invalid E025 address or deployment template');
  return source.replace(marker, ip);
}

// The pinned application is already bundled. Keep its only transformation explicit.
export function guardedServer(source) {
  const old = 'import { createServer } from "node:https";';
  const replacement = 'import { createServer } from "./https-guard.mjs";';
  demand(source.split(old).length === 2 && source.split('\n').includes(old) && !source.includes('./https-guard.mjs'),
    'Unexpected HTTPS import in signed E024 server');
  return source.replace(old, replacement);
}

export function checkPinnedSource(source) {
  demand(source.signerFingerprintSha256DER === signer, 'Untrusted E024 public key');
  demand(source.manifest.releaseId === base && source.checksumManifestSha256 === baseManifest,
    'Expected the approved E024 release and exact signed inventory');
}

function signed(dir, name, key) {
  const payload = read(resolve(dir, name));
  const signature = sign(null, payload, key);
  demand(verify(null, payload, createPublicKey(key), signature), 'Signature self-check failed');
  write(resolve(dir, name + '.sig'), signature);
}

function checksums(dir, files, key) {
  const lines = Object.keys(files).sort().map(path => {
    demand(sourcePath(path) && files[path] === sha(regular(resolve(dir, path))), 'Payload changed: ' + path);
    return files[path] + '  ' + path + '\n';
  });
  write(resolve(dir, 'SHA256SUMS'), lines.join(''));
  signed(dir, 'SHA256SUMS', key);
}

export function assertInventory(dir, expected) {
  const files = list(dir);
  demand(JSON.stringify(files) === JSON.stringify(Object.keys(expected).sort()), 'E025 inventory mismatch');
  for (const path of files) demand(sha(resolve(dir, path)) === expected[path], 'E025 checksum mismatch: ' + path);
}

function build(out) {
  process.umask(0o077);
  const input = resolve(root, 'artifacts/e024-prebuilt/mily-os-platform_0.1.0-alpha.1-test.e024_linux_amd64');
  const source = verifyRefreshInput(input, resolve(input, '../test-signing-public.pem'));
  checkPinnedSource(source);
  const sdk = verifySDKSubset(input, json(resolve(root, 'config/platform-build-lock.json')));
  const prior = verifyRelease(resolve(input, 'app'));
  assertSourceHashes(root, {...prior.sourceHashes, ...prior.patchHashes});
  const inputs = deploymentFiles(resolve(root, 'deploy/e025'));
  const [ip] = execFileSync('python3', ['-I', '-B', resolve(dirname(script), 'target.py'),
    resolve(root, '.local/e025-ssh/target')], {encoding:'utf8'}).split(' ');
  const deployment = targetDeployment(inputs.get('deploy.py').toString(), ip);
  const entry = read(resolve(input, 'app/server.mjs'));
  demand(hash(entry) === source.files['app/server.mjs'], 'E024 server changed during assembly');
  const server = guardedServer(entry.toString());
  const key = createPrivateKey(readFileSync(privateFile(resolve(root, '.local/release-signing/test-ed25519-private.pem'))));
  const pub = createPublicKey(key);
  demand(pub.asymmetricKeyType === 'ed25519' && hash(pub.export({type:'spki', format:'der'})) === signer,
    'Signing key does not match the approved release public key');
  const pem = pub.export({type:'spki', format:'pem'});
  directory(dirname(out));
  demand(!out.startsWith(input + '/'), 'Output must be separate from the signed source');
  mkdirSync(out, {mode:0o700}); // Refuse any previous output, including a stale symlink.
  const dir = resolve(out, 'E025');
  mkdirSync(dir);
  const expected = {};
  const put = (name, data) => {
    write(resolve(dir, name), data);
    expected[name] = hash(data);
  };
  const reused = sorted(Object.fromEntries(Object.entries(source.files).filter(([name]) =>
    /^(app|bin|licenses)\//.test(name) && !['app/server.mjs','app/release.json'].includes(name))));
  for (const [name, digest] of Object.entries(reused)) {
    const path = resolve(dir, name);
    mkdirSync(dirname(path), {recursive:true});
    copyFileSync(regular(resolve(input, name)), path, constants.COPYFILE_EXCL);
    expected[name] = digest;
  }
  for (const [name, data] of inputs) {
    put(name === guard ? 'app/' + guard : name, name === 'deploy.py' ? deployment : data);
  }
  put('app/server.mjs', server);
  const files = sorted({...prior.files, 'server.mjs':hash(server), [guard]:hash(inputs.get(guard))});
  const buildId = 'alpha-e025-' + hash(document(files)).slice(0, 24);
  const sourceHashes = Object.fromEntries([...inputs].map(([name, data]) => ['deploy/e025/' + name, hash(data)]));
  for (const path of ['scripts/release/e025/build.mjs', 'scripts/release/e025/target.py',
    'scripts/release/archive.py', 'scripts/release/e025/check-archive.py']) {
    sourceHashes[path] = sha(regular(resolve(root, path)));
  }
  put('app/release.json', document({...prior, buildId, files,
    sourceHashes:{...prior.sourceHashes, ['deploy/e025/' + guard]:hash(inputs.get(guard))}}));
  verifyRelease(resolve(dir, 'app'));
  put('test-signing-public.pem', pem);
  put('provenance.json', document({
    format:1, sourceReleaseId:base, sourceBuildId:prior.buildId, sourceManifestSha256:baseManifest,
    sourceManifestSignatureSha256:source.signatureSha256, sourceProvenanceSha256:source.files['provenance.json'],
    publicKeyFingerprintSha256DER:signer, sdk:sdk.id, upstreamRevision:prior.baseline,
    applicationRecompiled:false, reusedFiles:reused, sourceHashes,
    deploymentTarget:{template:'deploy/e025/deploy.py', renderedSha256:hash(deployment)},
    transformation:{path:'app/server.mjs', before:hash(entry), after:hash(server),
      description:'Replace the sole node:https createServer import with ./https-guard.mjs'},
  }));
  const releaseId = 'e025-' + hash(document({version, payload:sorted(expected)})).slice(0,24);
  const index = {format:1, role:'platform', version, releaseId, sourceReleaseId:base,
    targetVersion:prior.targetVersion, buildId, archive, debian:'12', arch:'amd64',
    runtime:prior.runtime, compatibility:prior.compatibility, origin:'https://mily.midimily.com:8447',
    publicKeyFingerprintSha256DER:signer, capacityValidated:false, productionReady:false};
  put('release-index.json', document(index));
  assertSourceHashes(root, sourceHashes);
  assertInventory(dir, expected);
  checksums(dir, expected, key);
  // archive.py preserves modes. Make the installed artifact usable under a non-root UID.
  for (const name of list(dir)) {
    const path = resolve(dir, name);
    chmodSync(path, name.startsWith('bin/') || operations.includes(name) && name.endsWith('.py') ? 0o755 : 0o644);
    for (let d = dirname(path); d !== out; d = dirname(d)) chmodSync(d, 0o755);
  }
  const target = resolve(out, archive);
  execFileSync('python3', [resolve(root, 'scripts/release/archive.py'), out, 'E025', target], {timeout:180000});
  execFileSync('python3', [resolve(root, 'scripts/release/e025/check-archive.py'), dir, target], {timeout:120000});
  signed(out, archive, key);
  write(resolve(out, 'test-signing-public.pem'), pem);
  write(resolve(out, 'release-index.json'), document(index));
  checksums(out, {[archive]:sha(target), [archive + '.sig']:sha(target + '.sig'),
    'release-index.json':expected['release-index.json'], 'test-signing-public.pem':hash(pem)}, key);
  console.log(JSON.stringify({directory:out, ...index, archiveSha256:sha(target), reusedFiles:Object.keys(reused).length}));
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  demand(process.argv.length === 3, 'Usage: node scripts/release/e025/build.mjs <new-output-dir>');
  build(resolve(process.argv[2]));
}
