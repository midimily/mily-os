// Optional Mac release check. No executable from the artifacts is launched.
import {createHash, createPublicKey, verify} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {demand, hash, read, regular, verifyRelease} from '../../../p0/alpha/release.mjs';

const root = fileURLToPath(new URL('../../../',import.meta.url));
const a = resolve(root,'artifacts/e021-1796903161458/mily-os-vite-agent_0.1.0-alpha.1-test.e021_linux_amd64');
const b = resolve(root,'artifacts/e025-direct/E025');
const key = createPublicKey(readFileSync(regular(resolve(b,'test-signing-public.pem'))));
const fingerprint = createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('hex');
demand(fingerprint === '37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160', 'Unrecognized signer');

function signed(dir, files) {
  const manifest = readFileSync(regular(resolve(dir,'SHA256SUMS')));
  demand(verify(null, manifest, key, readFileSync(regular(resolve(dir,'SHA256SUMS.sig')))), 'Invalid signature');
  const rows = manifest.toString().split('\n');
  for (const file of files) {
    const expected = hash(regular(resolve(dir,file))) + '  ' + file;
    const entries = rows.filter(line=>line.slice(64) === '  ' + file);
    demand(entries.length === 1 && entries[0] === expected, 'Unsigned or modified file: ' + file);
  }
}
signed(a,['kit.json','app/collector.mjs']);
signed(b,['release-index.json','app/release.json','app/collector.mjs','app/server.mjs']);
const kit = read(resolve(a,'kit.json')), index = read(resolve(b,'release-index.json'));
demand(kit.role === 'collector' && kit.releaseId === 'e021-1796903161458' &&
  index.role === 'platform' && index.releaseId === 'e025-ac9e0953c7ba72ed77d31533', 'Unexpected baseline');
const manifest = verifyRelease(resolve(b,'app'));
demand(manifest.buildId === index.buildId && hash(resolve(a,'app/collector.mjs')) === hash(resolve(b,'app/collector.mjs')),
  'Collector build mismatch');
const modules = ['identity/store','identity/monitoring','collector/receiver','collector/client',
  'collector/application-protocol','collector/application-sample','collector/protocol','collector/application-view'];
for (const module of modules) {
  const file = 'p0/' + module + '.mjs';
  demand(hash(resolve(root,file)) === manifest.sourceHashes[file], 'Local module differs from E025: ' + file);
}
console.log(JSON.stringify({collector:kit.releaseId,platform:index.releaseId,sameCollectorBundle:true,
  sourceModulesMatched:modules.length,network:'not_checked',activated:false}));
execFileSync(process.execPath,['--test','tests/e029-product.test.mjs'],{cwd:root,stdio:'inherit'});
