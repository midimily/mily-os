import {createHash,createPrivateKey,createPublicKey,sign,verify} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {chmodSync,mkdirSync,readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {privateFile,regular,demand} from '../../../deploy/test-kit/policy.mjs';
const root=fileURLToPath(new URL('../../../',import.meta.url));
process.chdir(root);
process.umask(0o077);
demand(process.argv.length===3,'Usage: pnpm exec node scripts/release/e030/build.mjs new-folder');
const out=resolve(process.argv[2]);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const read=path=>readFileSync(regular(resolve(path)));
const key=createPrivateKey(readFileSync(privateFile(resolve('.local/release-signing/test-ed25519-private.pem'))));
const pub=createPublicKey(key);
const fingerprint=sha(pub.export({type:'spki',format:'der'}));
demand(fingerprint==='37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160','Unexpected signer');
execFileSync('bash',['artifacts/e029-vps/field.sh','verify'],{stdio:'inherit'});
execFileSync(process.execPath,['scripts/release/e029/check.mjs'],{stdio:'inherit'});
const baseline=JSON.parse(read('artifacts/e029-vps/release-index.json'));
const release=JSON.parse(read('artifacts/e025-direct/E025/app/release.json'));
const source='artifacts/e021-1796903161458/mily-os-vite-agent_0.1.0-alpha.1-test.e021_linux_amd64/bin/node';
const node='/opt/mily-e029-a-'+baseline.releases.A.sha256.slice(0,16)+'/agent/bin/node';
const files=['deploy/e030/a.sh','deploy/e030/passive.mjs','deploy/e030/agent.mjs',
  'p0/identity/policy.mjs',...['sample','protocol','application-protocol','application-sample','queue'].map(n=>'p0/collector/'+n+'.mjs')];
const tmp=mkdtempSync(resolve(tmpdir(),'mily-e030-'));
const dest=resolve(tmp,'E030');
const archive='mily-e030-passive.tar.gz';
mkdirSync(out,{mode:0o700});
function write(path,bytes,mode=0o600){
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,bytes,{flag:'wx',mode});
  chmodSync(path,mode);
}
try {
  let sums='';
  const add=(file,content)=>{
    demand(!content.includes('PRIVATE KEY-----'),'Private material refused');
    const target=resolve(dest,file);
    write(target,content,0o644);
    for(let d=dirname(target);d!==tmp;d=dirname(d))chmodSync(d,0o755);
    sums+=sha(content)+'  '+file+'\n';
  };
  for(const file of files){
    const bytes=read(file);
    if(file.startsWith('p0/'))demand(sha(bytes)===release.sourceHashes[file],'E025 drift '+file);
    add(file,bytes);
  }
  add('node-path',node+'\n');
  add('node.sha256',sha(read(source))+'  '+node+'\n');
  write(resolve(dest,'SHA256SUMS'),sums,0o644);
  execFileSync('python3',['-I','-B','scripts/release/archive.py',tmp,'E030',resolve(out,archive)]);
  const ops={'hosts.json':'artifacts/e029-vps/hosts.json','field.py':'scripts/release/e030/field.py',
    'capacity.py':'deploy/e030/capacity.py','field.sh':'scripts/release/e029/field.sh'};
  const hashes={[archive]:sha(read(resolve(out,archive)))};
  for(const [name,src] of Object.entries(ops)){
    const bytes=read(src);
    write(resolve(out,name),bytes);
    hashes[name]=sha(bytes);
  }
  const index=Buffer.from(JSON.stringify({version:'0.1.0-alpha.1-test.e030a.2',productionReady:false,
    hashes,manifest:sha(sums)},null,2)+'\n');
  const sig=sign(null,index,key);
  demand(verify(null,index,pub,sig),'Signature check');
  write(resolve(out,'test-signing-public.pem'),pub.export({type:'spki',format:'pem'}));
  write(resolve(out,'release-index.json'),index);
  write(resolve(out,'release-index.json.sig'),sig);
  execFileSync('bash',[resolve(out,'field.sh'),'verify'],{stdio:'inherit'});
} finally {rmSync(tmp,{recursive:true,force:true});}
