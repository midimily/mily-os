import {readFileSync,writeFileSync,mkdirSync,cpSync,existsSync,chmodSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {execFileSync} from 'node:child_process';
import {sign} from 'node:crypto';
import {sha,demand,privateFile} from '../../../deploy/test-kit/policy.mjs';
const [outArg,keyArg]=process.argv.slice(2);
demand(process.argv.length===4,'Usage: export-source.mjs new-output-directory private-signing-key');
const out=resolve(outArg),key=readFileSync(privateFile(resolve(keyArg)));
demand(!existsSync(out),'Output exists');mkdirSync(out,{recursive:true,mode:0o700});const dir=resolve(out,'mily-os-source');mkdirSync(dir);
const git=args=>execFileSync('git',args,{encoding:'utf8'});
const paths=[...new Set(git(['ls-files','--cached','--others','--exclude-standard','-z']).split('\0').filter(Boolean))].sort();
const files={};
for(const p of paths){
 demand(!p.split('/').some(n=>['.local','artifacts','.git','node_modules'].includes(n))&&!/\.(pem|key|tgz|gz|zip)$/.test(p)&&!p.split('/').some(n=>n==='.env'||n.startsWith('.env.')),'Private/generated path refused');
 const to=resolve(dir,p);mkdirSync(dirname(to),{recursive:true});cpSync(p,to,{errorOnExist:true,force:false});files[p]=sha(to);
}
writeFileSync(resolve(dir,'SOURCE.json'),JSON.stringify({format:1,kind:'working-tree-snapshot',baseRevision:git(['rev-parse','HEAD']).trim(),dirty:!!git(['status','--porcelain']).trim(),files},null,2)+'\n');
const archive=resolve(out,'mily-os-source_e022.tar.gz');execFileSync('python3',['scripts/release/archive.py',out,'mily-os-source',archive]);writeFileSync(archive+'.sig',sign(null,readFileSync(archive),key));
console.log(JSON.stringify({archive,sha256:sha(archive),files:paths.length,sourceManifestSha256:sha(resolve(dir,'SOURCE.json'))}));
