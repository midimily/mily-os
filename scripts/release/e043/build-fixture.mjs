import {createRequire} from 'node:module';
import {join} from 'node:path';
import {root,readJson} from '../../lib/foundation.mjs';
const checkout=readJson('.local/p0/alpha-build.json').checkout;
const {build}=createRequire(join(checkout,'packages/workshop-backend/package.json'))('esbuild');
await build({absWorkingDir:root,entryPoints:['scripts/release/e043/fixture.mjs'],outfile:process.argv[2],
             bundle:true,format:'esm',platform:'node',target:'node24'});
