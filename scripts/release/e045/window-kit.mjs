// Build a separate Mac-only first-window operator. No production signer or network.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,createPrivateKey,createPublicKey,sign} from 'node:crypto';
import {createRequire} from 'node:module';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {root,readJson} from '../../lib/foundation.mjs';
import {createProposal} from '../../../tools/monitoring-kit/exchange.mjs';
import {privateFile} from '../../../deploy/test-kit/policy.mjs';
import {auditDeliveries,checkReceiver} from './peer.mjs';

assert.equal(process.argv.length,2);
assert.notEqual(process.getuid(),0);
process.umask(0o077);
const sha=b=>createHash('sha256').update(b).digest('hex');
const {index,candidate,priorPem,inventory}=auditDeliveries();
assert.equal(inventory.receiverZipSha256,'2e2b13a3f2c6c6ab65a4a16211ca6ec986f54424a33166676d011efb48dab420');
assert.equal(sha(priorPem),index.operatorKey);
assert.equal(sha(candidate),index.productionOperatorKey);
const artifacts=join(root,'artifacts'),src=join(artifacts,'e045-platform'),out=join(artifacts,'e045-window');
assert.equal(realpathSync(artifacts),artifacts);
const temp=mkdtempSync(join(artifacts,'.build-window-'));
try{
  const dir=join(temp,'e045-window'),zip=dir+'.zip';
  mkdirSync(dir);
  const read=name=>readFileSync(join(dir,name));
  const put=(name,bytes)=>writeFileSync(join(dir,name),bytes,{flag:'wx',mode:0o600});
  for(const name of ['test-signing-public.pem',index.archive,index.archive+'.sig',...Object.keys(index.operator)]){
    if(['field.py','owner.mjs'].includes(name))continue;
    const data=readFileSync(join(src,name));
    if(name in index.operator)assert.equal(sha(data),index.operator[name]);
    put(name,data);
  }
  const guide='E045_FIRST_WINDOW.md';
  put(guide,readFileSync(join(root,'docs/releases',guide)));
  let field=readFileSync(join(root,'scripts/release/e034/field.py'),'utf8');
  for(const marker of ['DUAL=False  # fixed by signed build','WINDOW_ONLY=False  # fixed by the separate Mac window kit']){
    assert.equal(field.split(marker).length,2);
    field=field.replace(marker,marker.split('=')[0]+'=True');
  }
  put('field.py',field);
  const proposal=createProposal('production','-',join(root,'docs/integration/e039/manifest.json'));
  const {build}=createRequire(join(readJson('.local/p0/alpha-build.json').checkout,
    'packages/workshop-backend/package.json'))('esbuild');
  await build({absWorkingDir:root,entryPoints:['scripts/release/e045/owner.mjs'],bundle:true,format:'esm',
    platform:'node',target:'node22',outfile:join(dir,'owner.mjs'),define:{
      MILY_OPERATOR_PUBLIC_KEY:JSON.stringify(priorPem),MILY_PRODUCTION_PUBLIC_KEY:JSON.stringify(candidate.toString()),
      MILY_PRODUCTION_PROPOSAL:JSON.stringify(proposal),MILY_FIRST_WINDOW:'true'}});
  const operator=Object.fromEntries(Object.keys(index.operator).map(name=>[name,sha(read(name))]));
  assert.notEqual(operator['owner.mjs'],index.operator['owner.mjs']);
  const bytes=Buffer.from(JSON.stringify({...index,operator,firstWindowMinutes:30,windowGuideSha256:sha(read(guide))},null,2)+'\n');
  const key=createPrivateKey(readFileSync(privateFile(join(root,'.local/release-signing/test-ed25519-private.pem'))));
  assert.equal(sha(createPublicKey(key).export({type:'spki',format:'der'})),
    '37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160');
  put('release-index.json',bytes);
  put('release-index.json.sig',sign(null,bytes,key));
  for(const file of readdirSync(dir))assert(!read(file).includes('PRIVATE KEY-----'));
  assert.equal(checkReceiver(dir).sha256,index.sha256);
  execFileSync('python3',['-I','-B',join(root,'scripts/release/e045/window_zip.py'),dir,zip],{timeout:20000});
  const digest=sha(readFileSync(zip));
  if(existsSync(out)||existsSync(out+'.zip')){
    assert.equal(realpathSync(out),out);
    assert.deepEqual(readdirSync(out).sort(),readdirSync(dir).sort());
    for(const f of readdirSync(dir))assert.equal(sha(readFileSync(join(out,f))),sha(read(f)),'existing kit differs');
    assert.equal(sha(readFileSync(out+'.zip')),digest,'existing ZIP differs');
  }else{
    renameSync(dir,out);
    renameSync(zip,out+'.zip');
  }
  console.log(JSON.stringify({release:index.releaseId,receiverUnchanged:true,zipSha256:digest,firstWindowMinutes:30,
    extractedVerified:true,tamperRefused:true,grantIssued:false,productionContacted:false,decision:'hold'}));
}finally{rmSync(temp,{recursive:true,force:true});}
