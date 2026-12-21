// One-time local preparation. No access to an existing issuer, no claims or tokens.
import {generateKeyPairSync} from 'node:crypto';
import {lstatSync,mkdirSync,realpathSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {root} from '../../lib/foundation.mjs';
import {digest} from '../../../p0/platform/activation.mjs';

process.umask(0o077);
const base=join(root,'.local'),home=join(base,'e045-owner');
const info=lstatSync(base);
if(process.argv.length!==2||realpathSync(base)!==base||!info.isDirectory()||
  info.uid!==process.getuid()||(info.mode&0o022))throw Error('unsafe_key_directory');
// Exclusive creation is deliberate. A rerun must never replace an approved public key.
mkdirSync(home,{mode:0o700});
const {publicKey,privateKey}=generateKeyPairSync('ed25519');
const pem=publicKey.export({type:'spki',format:'pem'});
const save=(name,data)=>writeFileSync(join(home,name),data,{flag:'wx',mode:0o600,flush:true});
save('owner.pem',privateKey.export({type:'pkcs8',format:'pem'}));
save('operator.pem',pem);
console.log(JSON.stringify({candidatePublicKeySha256:digest(pem),grantsIssued:0,productionV2:false}));
