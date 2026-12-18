import {execFileSync} from 'node:child_process';
import {createHash, createPrivateKey, createPublicKey, sign, verify} from 'node:crypto';
import {chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {demand, privateFile, regular} from '../../../deploy/test-kit/policy.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const files = [
  'deploy/e028/inspect-a.mjs', 'deploy/e028/inspect_b.py',
  'p0/collector/application-sample.mjs', 'p0/collector/application-protocol.mjs',
  'p0/identity/policy.mjs',
];
const archive = 'mily-os-e028-inspect.tar.gz';
const target = process.argv[2];
demand(process.argv.length === 3 && target, 'Usage: node scripts/release/e028/build.mjs <new-directory>');
process.umask(0o077);
const key = createPrivateKey(readFileSync(privateFile(resolve(root,'.local/release-signing/test-ed25519-private.pem'))));
const pub = createPublicKey(key);
demand(pub.asymmetricKeyType === 'ed25519' && hash(pub.export({type:'spki',format:'der'})) ===
  '37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160', 'Unexpected test signer');
const tmp = mkdtempSync(resolve(tmpdir(), 'mily-e028-'));
try {
  const inputs = {};
  for (const file of files) {
    const data = readFileSync(regular(resolve(root, file)));
    demand(data.length > 0 && !data.includes(0) && !/-----BEGIN [^\n]*PRIVATE KEY-----/.test(data.toString()),
      'Unexpected input ' + file);
    inputs[file] = hash(data);
    const path = resolve(tmp, 'E028', file);
    mkdirSync(dirname(path), {recursive:true});
    writeFileSync(path, data, {flag:'wx'});
    chmodSync(path, 0o644);
    for (let dir = dirname(path); dir !== tmp; dir = dirname(dir)) chmodSync(dir,0o755);
  }
  const dest = resolve(tmp, archive);
  execFileSync('python3', ['-I','-B',resolve(root,'scripts/release/archive.py'),tmp,'E028',dest]);
  execFileSync('python3', ['-I','-B','-c', `
import json, sys, tarfile, hashlib
expected = json.loads(sys.argv[2])
with tarfile.open(sys.argv[1], 'r:gz') as tar:
    for m in tar:
        if m.isdir() and m.name in ('E028','E028/deploy','E028/deploy/e028','E028/p0','E028/p0/collector','E028/p0/identity'):
            continue
        if not m.isfile() or not m.name.startswith('E028/') or m.mode != 0o644:
            raise ValueError('unexpected member')
        if hashlib.sha256(tar.extractfile(m).read()).hexdigest() != expected.pop(m.name[5:]):
            raise ValueError('bad archive content')
    if expected:
        raise ValueError('missing component')
`, dest, JSON.stringify(inputs)]);
  const bytes = readFileSync(dest);
  const signature = sign(null, bytes, key);
  demand(verify(null, bytes, pub, signature), 'Archive verification failed');
  mkdirSync(target, {mode:0o700});
  const write = (name, data) => writeFileSync(resolve(target, name), data, {flag:'wx', mode:0o600});
  write(archive, bytes);
  write(archive + '.sig', signature);
  write('test-signing-public.pem', pub.export({type:'spki', format:'pem'}));
  write('SHA256SUMS', hash(bytes) + '  ' + archive + '\n');
  console.log(JSON.stringify({archive, sha256:hash(bytes), bytes:bytes.length, files:files.length}));
} finally {
  rmSync(tmp, {recursive:true, force:true});
}
