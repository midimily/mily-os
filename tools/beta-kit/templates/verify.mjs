import {fileURLToPath} from 'node:url';
import {cli} from './vendor/tools/beta-kit/project.mjs';
cli(null,['check',fileURLToPath(new URL('.',import.meta.url)),...process.argv.slice(2)]);
