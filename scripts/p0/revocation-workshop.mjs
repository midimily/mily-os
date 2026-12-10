import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { root, readJson } from '../lib/foundation.mjs';
import { prepareWorkshop } from './workshop-prepare.mjs';
import { runLab } from './lab-runner.mjs';
const mode = process.argv[2] ?? '--docker';
if (process.argv.length > 3 || !['--local', '--docker'].includes(mode)) throw new Error('Usage: pnpm p0:revocation:workshop [--local|--docker]');
const manifest = readJson('.local/p0/revocation-build.json');
for (const [path, hash] of Object.entries(manifest.patchHashes)) {
  if (createHash('sha256').update(readFileSync(resolve(root, path))).digest('hex') !== hash) throw new Error('Rebuild changed patches first');
}
const prepared = await prepareWorkshop('.local/p0/revocation-build.json');
await runLab({ ...prepared, mode, kind: 'revocation-workshop', expectedTests: 7 });
