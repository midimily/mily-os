import {readFileSync,writeFileSync,cpSync,existsSync,mkdirSync} from 'node:fs';
import {resolve,relative,dirname} from 'node:path';
import {sign,createPublicKey} from 'node:crypto';
import {demand,inventory,sha,privateFile,directory,verifyKit,json} from '../test-kit/policy.mjs';
const [inputArg,keyArg,outArg]=process.argv.slice(2);
demand(process.argv.length===5,'Usage: seal.mjs candidate local-private-key new-signed-directory');
demand(process.getuid?.()!==0,'Use a non-root deployment identity');
const input=directory(resolve(inputArg)),keyPath=resolve(keyArg),out=resolve(outArg),key=readFileSync(privateFile(keyPath));
demand(!keyPath.startsWith(input+'/')&&!keyPath.startsWith(out+'/'),'Keep private signing key outside artifacts');
demand(!existsSync(out)&&directory(dirname(out)),'New output directory required');
const m=json(resolve(input,'kit.json'));demand(m.role==='platform'&&m.version==='0.1.0-alpha.1-test.e022'&&m.trust==='local-build','Expected E022 local candidate');
inventory(input);cpSync(input,out,{recursive:true,errorOnExist:true,force:false});
const sums=inventory(out).map(p=>sha(p)+'  '+relative(out,p)).sort().join('\n')+'\n';
writeFileSync(resolve(out,'SHA256SUMS'),sums,{flag:'wx'});writeFileSync(resolve(out,'SHA256SUMS.sig'),sign(null,Buffer.from(sums),key),{flag:'wx'});
// Public key stays outside the package inventory and is explicitly installed as local trust.
const pub=out+'.public.pem';writeFileSync(pub,createPublicKey(key).export({type:'spki',format:'pem'}),{flag:'wx',mode:0o644});
verifyKit(out,pub);console.log(JSON.stringify({signedDirectory:out,publicKey:pub,trust:'local-build',releaseId:m.releaseId}));
