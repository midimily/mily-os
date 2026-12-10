import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { root } from '../lib/foundation.mjs';
import { runLab } from './lab-runner.mjs';

const mode = process.argv[2] ?? '--docker';
if (process.argv.length > 3 || !['--local', '--docker'].includes(mode)) throw new Error('Usage: pnpm p0:identity [--local|--docker]');
const { prepareWorkshop } = await import('./workshop-prepare.mjs');
const prepared = await prepareWorkshop();
const require = createRequire(resolve(root, '.local/p0/upstream/packages/workshop-backend/package.json'));
const { build } = await import(pathToFileURL(require.resolve('esbuild')));
for (const [entry, output] of [['server.mjs', 'identity-server.mjs'], ['manage.mjs', 'identity-manage.mjs'], ['check.mjs', 'check.mjs']]) {
  await build({ entryPoints: [resolve(root, 'p0/identity', entry)], outfile: resolve(prepared.directory, output),
    bundle: true, platform: 'node', format: 'esm', target: 'node24', alias: { capnweb: require.resolve('capnweb'), jose: require.resolve('jose') } });
}
const identitySourceHashes = Object.fromEntries(readdirSync(resolve(root, 'p0/identity')).sort().map(name => [
  `p0/identity/${name}`, createHash('sha256').update(readFileSync(resolve(root, 'p0/identity', name))).digest('hex') ]));
const { directory, ...manifest } = prepared;
writeFileSync(resolve(directory, 'manifest.json'), JSON.stringify({ ...manifest, identitySourceHashes }, null, 2) + '\n');
writeFileSync(resolve(root, '.local/p0/identity.json'), JSON.stringify({ ...prepared, identitySourceHashes }, null, 2) + '\n');
await runLab({ ...prepared, mode, kind: 'identity', expectedTests: 9 });
