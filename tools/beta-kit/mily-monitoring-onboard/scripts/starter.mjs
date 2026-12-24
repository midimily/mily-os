import {fileURLToPath} from 'node:url';
import {cli} from '../assets/vendor/tools/beta-kit/project.mjs';
cli(fileURLToPath(new URL('../assets/',import.meta.url)),process.argv.slice(2));
