import {mkdirSync,realpathSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {root} from '../lib/foundation.mjs';
import {sha,version} from '../../tools/beta-kit/sdk.mjs';
import {agentArchive} from './kit.mjs';

const bytes=agentArchive(),sha256=sha(bytes);
const dir=join(root,'artifacts','beta-agent');
mkdirSync(dir,{recursive:true});
if(realpathSync(dir)!==dir)throw Error('unsafe_output');
const name='mily-os-agent-'+version+'-'+sha256.slice(0,12)+'.zip';
const archive=join(dir,name);
for(const [file,data] of [[archive,bytes],[archive+'.sha256',Buffer.from(sha256+'  '+name+'\n')]]){
  try{writeFileSync(file,data,{flag:'wx',mode:0o600});}
  catch(e){if(e.code!=='EEXIST'||!readFileSync(file).equals(data))throw e;}
}
console.log(JSON.stringify({archive,version,sha256,bytes:bytes.length,production:false}));
