import {readFileSync} from 'node:fs';
import {runCollector} from './client.mjs';
const [operation,path,...extra]=process.argv.slice(2);
try{if(extra.length||!['once','run'].includes(operation)||!path)throw new Error('Usage: once|run config.json');await runCollector(JSON.parse(readFileSync(path,'utf8')),operation==='once')}catch(e){console.error(e.message);process.exitCode=1}
