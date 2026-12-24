import {once} from './vendor/tools/beta-kit/sender.mjs';
import {output} from './vendor/tools/beta-kit/spool.mjs';

await output(()=>{
  if(process.argv.length!==4||process.argv[2]!=='once')throw Error('usage');
  return once(process.argv[3]);
});
