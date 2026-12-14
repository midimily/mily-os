import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {generateKeyPairSync,sign,createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {verifySDK,sdkFingerprint,checkSDKSource,storageContract} from '../deploy/source/sdk.mjs';

function fixture(t){
 const root=realpathSync(mkdtempSync(resolve(tmpdir(),'mily-sdk-')));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const sdk=resolve(root,'sdk');mkdirSync(sdk);const pair=generateKeyPairSync('ed25519'),key=resolve(root,'pub.pem');writeFileSync(key,pair.publicKey.export({type:'spki',format:'pem'}));
 writeFileSync(resolve(sdk,'payload'),'actual artifact bytes');
 const hash=b=>createHash('sha256').update(b).digest('hex');
 const manifest={format:1,id:'test-sdk',arch:'amd64',debian:'12',files:{payload:hash('actual artifact bytes')}};
 const bytes=Buffer.from(JSON.stringify(manifest));writeFileSync(resolve(sdk,'sdk.json'),bytes);writeFileSync(resolve(sdk,'sdk.json.sig'),sign(null,bytes,pair.privateKey));
 const lock={format:1,id:manifest.id,arch:'amd64',debian:'12',manifestSha256:hash(bytes),publicKeyFingerprintSha256DER:sdkFingerprint(key)};
 return {root,sdk,key,lock,manifest};
}
test('SDK accepts exact signed content and rejects tampering, extra files, wrong lock and key',t=>{
 const f=fixture(t);assert.equal(verifySDK(f.sdk,f.key,f.lock).id,'test-sdk');
 assert.throws(()=>verifySDK(f.sdk,f.key,{...f.lock,id:'other'}),/identity/);
 assert.throws(()=>verifySDK(f.sdk,f.key,{...f.lock,manifestSha256:'0'.repeat(64)}),/manifest/);
 assert.throws(()=>verifySDK(f.sdk,f.key,{...f.lock,publicKeyFingerprintSha256DER:'0'.repeat(64)}),/fingerprint/);
 writeFileSync(resolve(f.sdk,'unlisted'),'injection');assert.throws(()=>verifySDK(f.sdk,f.key,f.lock),/inventory/);rmSync(resolve(f.sdk,'unlisted'));
 writeFileSync(resolve(f.sdk,'payload'),'tampered');assert.throws(()=>verifySDK(f.sdk,f.key,f.lock),/file mismatch/);
});
test('old SDK cannot build changed patch or dependency input',t=>{
 const {root}=fixture(t);mkdirSync(resolve(root,'config'));writeFileSync(resolve(root,'config/upstream-baseline.json'),JSON.stringify({commit:'pinned'}));writeFileSync(resolve(root,'patch'),'old');
 writeFileSync(resolve(root,'package.json'),JSON.stringify({packageManager:'pnpm@10.30.1',devDependencies:{typescript:'5.9.3',ajv:'8.17.1'}}));writeFileSync(resolve(root,'.node-version'),'22.22.3');
 const m={dependencies:[{name:'typescript',version:'5.9.3'},{name:'ajv',version:'8.17.1'}],inputs:{pnpm:{version:'10.30.1'},node22:{version:'22.22.3'}},baseline:'pinned',patchHashes:{patch:createHash('sha256').update('old').digest('hex')},buildInputHashes:{}};
 checkSDKSource(root,m);writeFileSync(resolve(root,'patch'),'new');assert.throws(()=>checkSDKSource(root,m),/source mismatch/);
});
test('storage contract includes local state and has stable logical upstream order',t=>{
 const {root,sdk}=fixture(t);writeFileSync(resolve(sdk,'schema'),'upstream');
 for(const p of ['p0/collector/receiver.mjs','p0/identity/monitoring-store.mjs','p0/identity/store.mjs']){mkdirSync(resolve(root,p,'..'),{recursive:true});writeFileSync(resolve(root,p),p)}
 const m={contractInputs:['schema']},classes=['User'];
 const before=storageContract(root,sdk,m,classes);writeFileSync(resolve(root,'p0/identity/store.mjs'),'changed-schema');assert.notEqual(storageContract(root,sdk,m,classes),before);
});
test('host extractor refuses traversal, symlink and duplicate archive entries before writing',t=>{
 const {root}=fixture(t);
 for(const kind of ['traversal','symlink','duplicate']){
  const archive=resolve(root,kind+'.tgz'),dest=resolve(root,kind);mkdirSync(dest);
  execFileSync('python3',['-c',`import tarfile,io,sys\nt=tarfile.open(sys.argv[1],'w:gz')\ni=tarfile.TarInfo('../escape' if sys.argv[2]=='traversal' else 'file')\ni.size=1\nif sys.argv[2]=='symlink': i.type=tarfile.SYMTYPE;i.linkname='/tmp/escape';i.size=0\nt.addfile(i,io.BytesIO(b'x'))\nif sys.argv[2]=='duplicate': t.addfile(i,io.BytesIO(b'x'))\nt.close()`,archive,kind]);
  assert.throws(()=>execFileSync('python3',['deploy/source/sdk.py','unpack-input',archive,dest],{stdio:'pipe'}),/Command failed/);
 }
});
