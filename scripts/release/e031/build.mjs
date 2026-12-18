import {createHash,createPrivateKey,createPublicKey,sign,verify} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {chmodSync,mkdirSync,readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {privateFile,regular} from '../../../deploy/test-kit/policy.mjs';
import assert from 'node:assert/strict';

process.chdir(fileURLToPath(new URL('../../../',import.meta.url)));
process.umask(0o077);
assert.equal(process.argv.length,3,'Provide an unused output directory');
const out=resolve(process.argv[2]);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const read=path=>readFileSync(regular(resolve(path)));
for (const kit of ['e030-passive-r2','e030-overview','e029-vps'])
  execFileSync('bash',['artifacts/'+kit+'/field.sh','verify'],{stdio:'inherit'});
const a=JSON.parse(read('artifacts/e029-vps/release-index.json')).releases.A;
const b=JSON.parse(read('artifacts/e030-overview/release-index.json'));
assert.equal(b.releaseId,'e030b-c353755f8a5c36386535eb9a');
assert.equal(a.sha256.slice(0,16),'79fdc876bd14d925');
const key=createPrivateKey(readFileSync(privateFile(resolve('.local/release-signing/test-ed25519-private.pem'))));
const pub=createPublicKey(key);
assert.equal(sha(pub.export({type:'spki',format:'der'})),'37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160');
const node='/opt/mily-e029-a-'+a.sha256.slice(0,16)+'/agent/bin/node';
const nodeHash=sha(read('artifacts/e021-1796903161458/mily-os-vite-agent_0.1.0-alpha.1-test.e021_linux_amd64/bin/node'));
const nodeCheck=nodeHash+'  '+node+'\n';
assert.equal(execFileSync('tar',['-xOf','artifacts/e030-passive-r2/mily-e030-passive.tar.gz','E030/node.sha256'],{encoding:'utf8'}),nodeCheck);
const hashes={},inventories={};
mkdirSync(out,{mode:0o700});
function write(file,bytes) {
  assert(!bytes.includes('PRIVATE KEY-----'));
  mkdirSync(dirname(file),{recursive:true});
  writeFileSync(file,bytes,{flag:'wx'});
}
function signed(name){
  const bytes=read(out+'/'+name),sig=sign(null,bytes,key);
  assert(verify(null,bytes,pub,sig));
  write(out+'/'+name+'.sig',sig);
}
const temp=mkdtempSync(resolve(tmpdir(),'mily-e031-'));
try {
  for(const role of ['A','B']){
    const name='E031-'+role,dir=temp+'/'+name;
    let sums='';
    function add(file,data){
      const target=dir+'/'+file;
      write(target,data);
      chmodSync(target,0o644);
      for(let d=dirname(target);d!==temp;d=dirname(d))chmodSync(d,0o755);
      sums+=sha(data)+'  '+file+'\n';
    }
    add('role',role+'\n');
    add('manage.sh',read('deploy/e031/manage.sh'));
    const units=role==='A'?['launch.sh','mily-e031-passive.service']:['rotate.py','mily-e031-rotate.service','mily-e031-rotate.timer'];
    for (const file of units) add(file,read('deploy/e031/'+file));
    if(role==='A'){
      add('node-path',node+'\n');
      add('node.sha256',nodeCheck);
      const expected=JSON.parse(read('artifacts/e025-direct/E025/app/release.json')).sourceHashes;
      for(const file of ['p0/identity/policy.mjs',...['sample','protocol','application-protocol','application-sample','queue'].map(n=>'p0/collector/'+n+'.mjs'),
        'deploy/e030/agent.mjs','deploy/e030/passive.mjs','deploy/e031/continuous.mjs','deploy/e031/collector.mjs']){
        const data=read(file);
        if(file.startsWith('p0/'))assert.equal(sha(data),expected[file],file);
        add(file,data);
      }
    }
    write(dir+'/SHA256SUMS',sums);
    chmodSync(dir+'/SHA256SUMS',0o644);
    inventories[role]=sha(sums);
    const file=name+'.tar.gz';
    execFileSync('python3',['-I','-B','scripts/release/archive.py',temp,name,out+'/'+file]);
    hashes[file]=sha(read(out+'/'+file));
    signed(file);
  }
}finally{rmSync(temp,{recursive:true,force:true});}
for(const [file,src] of Object.entries({'field.py':'scripts/release/e031/field.py','field.sh':'scripts/release/e029/field.sh','hosts.json':'artifacts/e030-passive-r2/hosts.json'})){
  write(out+'/'+file,read(src));
  hashes[file]=sha(read(src));
}
write(out+'/test-signing-public.pem',pub.export({type:'spki',format:'pem'}));
write(out+'/release-index.json',JSON.stringify({version:'0.1.0-alpha.1-test.e031',productionReady:false,hashes,inventories},null,2)+'\n');
signed('release-index.json');
execFileSync('bash',[out+'/field.sh','verify'],{stdio:'inherit'});
