import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { root, readJson } from '../lib/foundation.mjs';
import { prepareWorkshop } from './workshop-prepare.mjs';
import { runLab } from './lab-runner.mjs';

const mode = process.argv[2] ?? '--docker';
if (process.argv.length > 3 || !['--local', '--docker'].includes(mode)) throw new Error('Usage: pnpm p0:revocation [--local|--docker]');
const buildManifest = readJson('.local/p0/revocation-build.json');
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
for (const [name, digest] of Object.entries(buildManifest.patchHashes)) if (hash(resolve(root, name)) !== digest) throw new Error('Rebuild changed upstream patches first');
const prepared = await prepareWorkshop('.local/p0/revocation-build.json');
const require = createRequire(resolve(root, '.local/p0/upstream/packages/workshop-backend/package.json'));
const { build } = await import(pathToFileURL(require.resolve('esbuild')));
for (const [source, output] of [['identity/server', 'identity-server'], ['identity/manage', 'identity-manage'],
  ['identity/sync', 'identity-sync'], ['revocation/check', 'check']]) {
  await build({ entryPoints: [resolve(root, `p0/${source}.mjs`)], outfile: resolve(prepared.directory, `${output}.mjs`),
    bundle: true, platform: 'node', format: 'esm', target: 'node24', alias: { capnweb: require.resolve('capnweb'), jose: require.resolve('jose') } });
}
const configPath = resolve(prepared.directory, 'workshop.capnp');
let config = readFileSync(configPath, 'utf8');
config = config.replace('(name = "ASSETS", service = "assets")', '(name = "MILY_REVOCATION_KEY", text = embed "revocation-key.txt"),(name = "ASSETS", service = "assets")');
config = config.replace('sockets = [', 'sockets = [(name = "control",address = "127.0.0.1:0",http = (),service = (name = "workshop",entrypoint = "MilySessionControl")),');
writeFileSync(configPath, config);
const sourceHashes = Object.fromEntries(['p0/identity', 'p0/revocation', 'p0/upstream'].flatMap(dir => readdirSync(resolve(root, dir)).sort().map(name => {
  const path = `${dir}/${name}`; return [path, hash(resolve(root, path))];
})));
const { directory, ...manifest } = prepared;
writeFileSync(resolve(directory, 'manifest.json'), JSON.stringify({ ...manifest, sourceHashes }, null, 2) + '\n');
writeFileSync(resolve(root, '.local/p0/revocation.json'), JSON.stringify({ directory, ...manifest, sourceHashes }, null, 2) + '\n');
await runLab({ ...prepared, mode, kind: 'revocation', expectedTests: 9 });
