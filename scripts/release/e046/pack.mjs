// Original Mac only. The E045-B receiver remains byte-identical. No grant signer or VPS contact.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createPrivateKey,createPublicKey,sign} from 'node:crypto';
import {linkSync,mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {root} from '../../lib/foundation.mjs';
import {privateFile} from '../../../deploy/test-kit/policy.mjs';
import {auditDeliveries,revisedSha} from '../e045/peer.mjs';
import {verifyKit} from './source.mjs';
import {issuer,sha,files,read,verifyPackage} from './verify.mjs';

assert.equal(process.argv.length,3);
const mode=process.argv[2];
assert(['pack','verify'].includes(mode)&&process.getuid()!==0);
process.umask(0o077);
const {index,inventory}=auditDeliveries();
const kit=verifyKit();
const out=join(root,'artifacts'),name='e046-alpha',dest=join(out,name+'.zip');
assert.equal(realpathSync(out),out);
const tmp=mkdtempSync(join(out,'.e046-'));
try{
  const dir=join(tmp,name),zip=dir+'.zip';
  const paths=['artifacts/e045-platform.zip','docs/releases/E046_ALPHA.md','scripts/release/e046/verify.mjs'];
  const payload=Object.fromEntries(files.map((f,i)=>[f,read(join(root,paths[i]))]));
  const tools=['e045/admission.mjs','e045/peer.mjs','e045/joint.py','e043/cold.py',
    ...['alpha.mjs','review.mjs','page.mjs','source.mjs','recovery.py'].map(n=>'e046/'+n)];
  const manifest={format:1,stage:'E046',release:index.releaseId,decision:'hold',productionReady:false,
    plan:index.productionManifest,productionDefault:index.productionDefault,sourceTool:kit,
    senderZip:inventory.senderZipSha256,senderDeb:revisedSha,
    workspaceTools:Object.fromEntries(tools.map(n=>[n,sha(read(join(root,'scripts/release',n)))])),
    files:Object.fromEntries(files.map(n=>[n,sha(payload[n])]))};
  assert.equal(manifest.files[files[0]],inventory.receiverZipSha256);
  if(mode==='pack'){
    mkdirSync(dir,{mode:0o700});
    const put=(n,bytes)=>writeFileSync(join(dir,n),bytes,{mode:0o600,flag:'wx'});
    for(const n of files)put(n,payload[n]);
    const key=createPrivateKey(read(privateFile(join(root,'.local/release-signing/test-ed25519-private.pem')),1024));
    const pub=createPublicKey(key);
    assert.equal(sha(pub.export({format:'der',type:'spki'})),issuer);
    const bytes=Buffer.from(JSON.stringify(manifest,null,2)+'\n');
    put('test-signing-public.pem',pub.export({format:'pem',type:'spki'}));
    put('alpha.json',bytes);
    put('alpha.json.sig',sign(null,bytes,key));
    assert.deepEqual(verifyPackage(dir),manifest);
  }else read(dest);
  // Deterministic container. Unpack only fixed names to a fresh temporary directory.
  execFileSync('python3',['-I','-B','-c',String.raw`
import sys,zipfile
from pathlib import Path
mode,src,zpath=sys.argv[1:4]
src=Path(src)
names=sorted(sys.argv[4:])
if mode=='pack':
    with zipfile.ZipFile(zpath,'x') as z:
        for name in names:
            z.writestr(zipfile.ZipInfo(src.name+'/'+name),(src/name).read_bytes())
out=src.parent/'checked'
out.mkdir(mode=0o700)
with zipfile.ZipFile(zpath) as z:
    if z.namelist()!=[src.name+'/'+name for name in names] or sum(f.file_size for f in z.infolist())>4194304:
        raise ValueError('unexpected release contents')
    for name in names:
        (out/name).write_bytes(z.read(src.name+'/'+name))
`,mode,dir,mode==='pack'?zip:dest,...files,'alpha.json','alpha.json.sig','test-signing-public.pem'],{timeout:10000});
  const checked=join(tmp,'checked');
  assert.deepEqual(verifyPackage(checked),manifest);
  if(mode==='pack'){
    try{linkSync(zip,dest);}
    catch(error){if(error.code!=='EEXIST')throw error;assert.equal(sha(read(dest)),sha(read(zip)));}
  }
}finally{rmSync(tmp,{recursive:true,force:true});}
console.log(JSON.stringify({file:'artifacts/'+name+'.zip',sha256:sha(read(dest)),release:index.releaseId,
  workspaceVerified:true,productionReady:false,decision:'hold'}));
