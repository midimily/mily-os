import {manage,output} from './vendor/tools/beta-kit/spool.mjs';
await output(()=>manage(process.argv.slice(2)));
