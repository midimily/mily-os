import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync,readFileSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {generateKeyPairSync,sign,createHash} from 'node:crypto';
import {assertSourceHashes,assertRefreshSources,verifyRefreshInput,verifySDKSubset,verifyPayload} from '../scripts/release/prebuilt/inputs.mjs';

const hash=data=>createHash('sha256').update(data).digest('hex');
function fixture(t){
 const dir=realpathSync(mkdtempSync(resolve(tmpdir(),'mily-prebuilt-')));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const put=(p,data)=>{mkdirSync(dirname(resolve(dir,p)),{recursive:true});writeFileSync(resolve(dir,p),data)};
 return {dir,put};
}
function sdkFixture(t){
 const f=fixture(t),pair=generateKeyPairSync('ed25519');
 const payload={'runtime/bin/node':'node ELF fixture','runtime/bin/workerd':'workerd ELF fixture','licenses/runtime.txt':'license fixture','kernel/bundle/server.js':'kernel fixture','kernel/UPSTREAM-LICENSE':'upstream notice fixture'};
 for(const [p,content] of Object.entries(payload))f.put(p.startsWith('runtime/')?p.slice(8):p.startsWith('kernel/')?'app/'+p.slice(7):p,content);
 const m={format:1,id:'fixture-sdk',arch:'amd64',debian:'12',files:Object.fromEntries(Object.entries(payload).map(([p,c])=>[p,hash(c)]))},raw=JSON.stringify(m);
 f.put('build-inputs/sdk.json',raw);f.put('build-inputs/sdk.json.sig',sign(null,Buffer.from(raw),pair.privateKey));
 f.put('build-inputs/sdk-public.pem',pair.publicKey.export({type:'spki',format:'pem'}));
 return {...f,lock:{id:m.id,manifestSha256:hash(raw),publicKeyFingerprintSha256DER:hash(pair.publicKey.export({type:'spki',format:'der'}))}};
}
test('prebuilt runtime and kernel bytes require the pinned authenticated SDK, including exact notices',t=>{
 const f=sdkFixture(t);assert.equal(verifySDKSubset(f.dir,f.lock).id,'fixture-sdk');
 f.put('bin/node','substituted executable');assert.throws(()=>verifySDKSubset(f.dir,f.lock),/SDK payload mismatch: bin\/node/);
 f.put('bin/node','node ELF fixture');f.put('licenses/extra.txt','unlisted');assert.throws(()=>verifySDKSubset(f.dir,f.lock),/inventory/);
 rmSync(resolve(f.dir,'licenses/extra.txt'));f.put('app/bundle/server.js','substituted kernel');assert.throws(()=>verifySDKSubset(f.dir,f.lock),/SDK payload mismatch/);
});
test('candidate metadata cannot replace the independent SDK fingerprint or locked manifest',t=>{
 const f=sdkFixture(t);assert.throws(()=>verifySDKSubset(f.dir,{...f.lock,publicKeyFingerprintSha256DER:'0'.repeat(64)}),/fingerprint/);
 f.put('build-inputs/sdk.json',readFileSync(resolve(f.dir,'build-inputs/sdk.json'),'utf8')+' ');
 assert.throws(()=>verifySDKSubset(f.dir,f.lock),/manifest/);
});
test('unsigned candidate handoff refuses changed, missing and extra files before signing',t=>{
 const f=fixture(t);f.put('app.js','verified build');
 f.put('payload.json',JSON.stringify({format:1,kind:'unsigned-prebuilt-candidate',files:{'app.js':hash('verified build')}}));
 assert.equal(verifyPayload(f.dir).format,1);
 f.put('extra','unexpected');assert.throws(()=>verifyPayload(f.dir),/inventory/);rmSync(resolve(f.dir,'extra'));
 f.put('app.js','altered');assert.throws(()=>verifyPayload(f.dir),/checksum/);rmSync(resolve(f.dir,'app.js'));assert.throws(()=>verifyPayload(f.dir),/inventory/);
});
test('source changes and escaping source names cannot be silently signed as the prepared build',t=>{
 const f=fixture(t);f.put('app.mjs','source');assertSourceHashes(f.dir,{'app.mjs':hash('source')});
 f.put('app.mjs','changed');assert.throws(()=>assertSourceHashes(f.dir,{'app.mjs':hash('source')}),/Source changed/);
 for(const p of ['../secret','/absolute','a/../secret','a//b'])assert.throws(()=>assertSourceHashes(f.dir,{[p]:hash('source')}),/Invalid build source/);
 assert.throws(()=>assertSourceHashes(f.dir,{}),/Missing/);
});

function refreshFixture(t){
 const f=fixture(t),pair=generateKeyPairSync('ed25519'),dir=resolve(f.dir,'package'),pub=resolve(f.dir,'trusted.pem');
 const put=(p,data)=>f.put('package/'+p,data),resource='{"profile":"previous-signed-resource-policy"}\n';
 put('tools/trial-resources.json',resource);put('app/collector.mjs','signed compiler output');
 put('kit.json',JSON.stringify({format:1,role:'platform',arch:'amd64',debian:'12',version:'0.1.0-alpha.1-test.e024',targetVersion:'0.1.0-alpha.1',releaseId:'e024-'+'a'.repeat(24),productionReady:false,queueSchema:1,trust:'prebuilt-test',resourceProfile:'e024-small-vps-trial',compatibility:{resourcePolicy:hash(resource)}}));
 const sums=['tools/trial-resources.json','app/collector.mjs','kit.json'].map(p=>hash(readFileSync(resolve(dir,p)))+'  '+p).sort().join('\n')+'\n';
 put('SHA256SUMS',sums);put('SHA256SUMS.sig',sign(null,Buffer.from(sums),pair.privateKey));f.put('trusted.pem',pair.publicKey.export({type:'spki',format:'pem'}));
 return {...f,dir,pub,put};
}
test('refresh authenticates the exact older package without imposing current resource thresholds',t=>{
 const f=refreshFixture(t);const result=verifyRefreshInput(f.dir,f.pub);
 assert.equal(result.manifest.releaseId,'e024-'+'a'.repeat(24));assert.match(result.checksumManifestSha256,/^[a-f0-9]{64}$/);
 const wrong=generateKeyPairSync('ed25519');f.put('../wrong.pem',wrong.publicKey.export({type:'spki',format:'pem'}));
 assert.throws(()=>verifyRefreshInput(f.dir,resolve(f.dir,'../wrong.pem')),/signature/);
 f.put('app/collector.mjs','replaced executable');assert.throws(()=>verifyRefreshInput(f.dir,f.pub),/checksum/);
});
test('refresh refuses injected or missing files even when existing listed files are signed',t=>{
 const f=refreshFixture(t);f.put('tools/injected.mjs','unlisted');assert.throws(()=>verifyRefreshInput(f.dir,f.pub),/inventory/);
 rmSync(resolve(f.dir,'tools/injected.mjs'));rmSync(resolve(f.dir,'app/collector.mjs'));assert.throws(()=>verifyRefreshInput(f.dir,f.pub),/inventory/);
});
test('refresh allows only deployment changes while compiler inputs and package dependencies stay fixed',t=>{
 const f=fixture(t);const compiled={'p0/collector/client.mjs':hash('client')};
 f.put('p0/collector/client.mjs','client');f.put('deploy/prebuilt/vps.py','new helper');f.put('package.json','fixed dependencies');
 const prior={...compiled,'deploy/prebuilt/vps.py':hash('old helper'),'package.json':hash('fixed dependencies')};
 const current={...compiled,'deploy/prebuilt/vps.py':hash('new helper'),'package.json':hash('fixed dependencies')};
 assertRefreshSources(f.dir,compiled,prior,current);
 assert.throws(()=>assertRefreshSources(f.dir,compiled,{'package.json':prior['package.json']},current),/omitted or changed compiled source/);
 f.put('package.json','changed dependencies');assert.throws(()=>assertRefreshSources(f.dir,compiled,prior,current),/Source changed/);
 f.put('package.json','fixed dependencies');f.put('p0/collector/client.mjs','changed client');assert.throws(()=>assertRefreshSources(f.dir,compiled,prior,current),/Source changed/);
});
