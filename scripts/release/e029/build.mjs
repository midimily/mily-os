import {createPrivateKey,createPublicKey,createHash,sign,verify} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {chmodSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,relative,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {privateFile,regular,inventory,verifyKit,demand} from '../../../deploy/test-kit/policy.mjs';
import {collector} from './product.mjs';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const digest=b=>createHash('sha256').update(b).digest('hex');
demand(process.argv.length===3,'Usage: build.mjs new-directory');
const out=resolve(process.argv[2]);
const agent=resolve(root,'artifacts/e021-1796903161458/mily-os-vite-agent_0.1.0-alpha.1-test.e021_linux_amd64');
const pubpath=resolve(root,'artifacts/e025-direct/E025/test-signing-public.pem');
const kit=verifyKit(agent,pubpath);
demand(kit.releaseId==='e021-1796903161458' && kit.role==='collector','Unexpected collector');
const key=createPrivateKey(readFileSync(privateFile(resolve(root,'.local/release-signing/test-ed25519-private.pem'))));
const pub=createPublicKey(key);
const pin=digest(pub.export({type:'spki',format:'der'}));
demand(pin==='37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160','Unexpected signing identity');
const pem=pub.export({type:'spki',format:'pem'});
execFileSync(process.execPath,[resolve(root,'scripts/release/e029/check.mjs')],{cwd:root,stdio:'inherit'});
process.umask(0o077);
mkdirSync(out,{mode:0o700});
const tmp=mkdtempSync(resolve(tmpdir(),'e029-build-'));
function write(path,bytes,mode=0o644) {
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,bytes,{flag:'wx',mode});
  chmodSync(path,mode);
}
function signed(name,bytes) {
  const sig=sign(null,bytes,key);
  demand(verify(null,bytes,pub,sig),'Invalid local signature');
  write(resolve(out,name+'.sig'),sig);
}
const releases={};
try {
  for (const role of ['A','B']) {
    const name='E029-'+role;
    const dest=resolve(tmp,name);
    const add=(file,bytes,executable=false)=>{
      demand(!bytes.includes('PRIVATE KEY-----'),'Private input rejected');
      const p=resolve(dest,file);
      write(p,bytes,executable?0o755:0o644);
      for(let d=dirname(p);d!==tmp;d=dirname(d))chmodSync(d,0o755);
    };
    const source=(file,target=file)=>add(target,readFileSync(regular(resolve(root,file))),file.endsWith('.sh'));
    add('test-signing-public.pem',pem);
    for (const file of ['p0/collector/application-sample.mjs','p0/collector/application-protocol.mjs',
      'p0/identity/policy.mjs']) source(file);
    if (role==='A') {
      source('deploy/e029/a.sh','a.sh');
      source('deploy/e029/collector.mjs','collector.mjs');
      add('collector.json',JSON.stringify(collector,null,2)+'\n');
      for(const file of inventory(agent)) {
        const rel=relative(agent,file);
        add('agent/'+rel,readFileSync(file),rel==='bin/node'||rel.endsWith('.sh'));
      }
    } else {
      for(const file of ['b.py','instance.py','product-cli.mjs'])source('deploy/e029/'+file,file);
      for(const file of ['scripts/release/e029/product.mjs','config/products/vite-ai.plan.json',
        'p0/alpha/lifecycle.mjs','p0/alpha/release.mjs','p0/identity/monitoring-store.mjs','p0/identity/store.mjs',
        'p0/identity/credential.mjs','p0/identity/workspace.mjs','p0/collector/receiver.mjs',
        'p0/collector/protocol.mjs','p0/collector/application-view.mjs','packages/monitoring-domain/src/health.ts']) source(file);
    }
    const files=inventory(dest).sort();
    const sums=files.map(p=>digest(readFileSync(p))+'  '+relative(dest,p)+'\n').join('');
    add('SHA256SUMS',sums);
    add('SHA256SUMS.sig',sign(null,Buffer.from(sums),key));
    const archive='mily-os-e029-'+role+'-debian'+(role==='A'?'13':'12')+'-amd64.tar.gz';
    execFileSync('python3',['-I','-B',resolve(root,'scripts/release/archive.py'),tmp,name,resolve(out,archive)]);
    const bytes=readFileSync(resolve(out,archive));
    signed(archive,bytes);
    releases[role]={archive,sha256:digest(bytes),bytes:bytes.length,files:files.length};
  }
  write(resolve(out,'test-signing-public.pem'),pem);
  const operatorFiles={};
  for(const name of ['field.sh','field.py','hosts.json']) {
    const path=resolve(root,name==='hosts.json'?'.local/e029':'scripts/release/e029',name);
    const bytes=readFileSync(regular(path));
    if(name==='hosts.json') {
      const hosts=JSON.parse(bytes);
      demand(Object.keys(hosts).sort().join()==='A,B' && hosts.A!==hosts.B &&
        [hosts.A,hosts.B].every(address=>typeof address==='string' && /^[0-9.]+$/.test(address)), 'Invalid target addresses');
    }
    write(resolve(out,name),bytes,name==='field.sh'?0o700:0o600);
    operatorFiles[name]=digest(bytes);
  }
  const index={format:1,operatorFiles,version:'0.1.0-alpha.1-test.e029',signer:pin,productionReady:false,releases};
  const data=Buffer.from(JSON.stringify(index,null,2)+'\n');
  write(resolve(out,'release-index.json'),data);
  signed('release-index.json',data);
  console.log(JSON.stringify(index));
} finally {rmSync(tmp,{recursive:true,force:true});}
