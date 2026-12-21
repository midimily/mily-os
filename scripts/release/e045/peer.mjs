// Never run field.sh or maintainer scripts from the peer. Only pinned Debian module bytes are replayed.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createPublicKey,verify} from 'node:crypto';
import {lstatSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {root} from '../../lib/foundation.mjs';
import {digest} from '../../../p0/platform/activation.mjs';
import {pilotManifest} from '../../../p0/platform/production.mjs';
import {compareTest} from '../e039/evidence.mjs';
import {manifest} from '../e039/v17.mjs';

export const candidatePin='172c2adc4cbbf732bb8661c06f9ea0e9331dd581bf436ee4e570e1cf82f05d77';
export const debSha='d3e49b577222ff434620cf1cdf26970f1fddfc275adb98c40b31fa821abe5194';
export const revisedSha='0f7bfb1cb3900f6e2c2c33238dc48f6a72d9caf5b847d849c031159c5d48e40c';
const revisedInventory='20e6f7c6d8ef909061069f262d9287af48fa8a857953177d499d7957015d8da1';
const peerKey='9f536a5b51d4577b72954322b536b90cd3fb8809c8c150325f17c4686bd7a414';
const platformKey='37b38a64f4b6767cfc8730b487ee3963b07b2a8c2effc0dda7cab27834910160';
const deb='viteai-e039_1.8.0-1_amd64.deb';
const testPin='7760dbc660aa8a565341df763dba39774eedfd14712fdcfab57c8a1dd25b72b1';
export const negativeCases=['expired','future','excessiveLifetime','test','resource','project','install',
  'manifest','offline','audience','readerEqualsCollector','extraClaim','extraEnvelope','tokenMismatch'];

function bounded(path,max=1048576){
  const st=lstatSync(path);
  assert(st.isFile()&&st.nlink===1&&st.size>0&&st.size<=max&&realpathSync(path)===path);
  return readFileSync(path);
}

export function signed(dir,name,pub,pin,max=65536) {
  const key=createPublicKey(bounded(join(dir,pub),512));
  assert.equal(key.asymmetricKeyType,'ed25519');
  assert.equal(digest(key.export({type:'spki',format:'der'})),pin,'issuer changed');
  const bytes=bounded(join(dir,name),max);
  assert(verify(null,bytes,key,bounded(join(dir,name+'.sig'),64)),'invalid signature');
  return bytes;
}

export function checkIndex(dir=join(root,'artifacts/e042-platform')){
  const index=JSON.parse(signed(dir,'release-index.json','test-signing-public.pem',platformKey));
  assert.equal(index.releaseId,'e042-90577ec204895ece92b71553');
  assert.equal(index.operatorKey,testPin);
  assert.equal(index.environment,'test');
  assert.equal(index.productionReady,false);
  assert.equal(index.origin,'https://mily.midimily.com:8447');
  assert.equal(index.archive,'mily-os-platform_0.1.0-alpha.1-test.e042_debian12_amd64.tar.gz');
  assert.equal(digest(signed(dir,index.archive,'test-signing-public.pem',platformKey,4194304)),index.sha256);
  return index;
}

export function readCandidate(testPem) {
  const pem=bounded(join(root,'.local/e045-owner/operator.pem'),256);
  assert.equal(digest(pem),candidatePin,'candidate key not reviewed');
  const key=createPublicKey(pem);
  assert(key.asymmetricKeyType==='ed25519'&&!key.equals(createPublicKey(testPem)));
  return pem;
}

export function readPeer(dir=join(root,'../vite-ai-site/output/deploy/viteai-e039-v1.8'),revised=false){
  const file=revised?'viteai-e039_1.8.1-1_amd64.deb':deb;
  const sums=signed(dir,'SHA256SUMS','test-public.pem',peerKey);
  assert.equal(digest(sums),revised?revisedInventory:'52fdbc43e0a141eee9c6e1ea316b018f6b9aced2afe07179b08a59e06298bbf0',
    'new v1.8 bundle requires review');
  const files=new Map();
  for(const row of sums.toString().trimEnd().split('\n')){
    const match=/^([a-f0-9]{64})  ([A-Za-z0-9][A-Za-z0-9._-]*)$/.exec(row);
    assert(match&&!files.has(match[2]));
    const value=bounded(join(dir,match[2]));
    assert.equal(digest(value),match[1],'bundle file changed');
    files.set(match[2],value);
  }
  assert.equal(digest(files.get(file)),revised?revisedSha:debSha);
  const decoded=JSON.parse(execFileSync('python3',['-I','-B',join(root,'scripts/release/e039/read-deb.py'),'--v18'],
    {input:files.get(file),timeout:5000,maxBuffer:262144}));
  const runtime=Object.fromEntries(Object.entries(decoded).map(([name,b])=>[name,Buffer.from(b,'base64')]));
  for(const file of ['manifest.json','wechat.sql','grants.sql'])assert.deepEqual(runtime[file],files.get(file));
  assert.equal(digest(runtime['manifest.json']),pilotManifest);
  assert.equal(digest(runtime['operator.pem']),revised?candidatePin:testPin);
  const measurements=JSON.parse(files.get('results.json'));
  assert.equal(measurements.debSHA256,revised?revisedSha:debSha);
  if(revised){
    assert.equal(measurements.release,'viteai-e039-v1.8.1');
    assert.equal(measurements.e045A.debSHA256,revisedSha);
    assert.equal(measurements.e045A.operatorPemSHA256,candidatePin);
    assert.equal(measurements.e045A.excludedPemSHA256,testPin);
    assert.equal(measurements.e045A.manifestSHA256,pilotManifest);
    assert.equal(measurements.e045A.unchangedFiles,10);
    assert.deepEqual(measurements.e045A.rejectedClaims,negativeCases);
    assert.deepEqual(measurements.e045A.changedFiles,['./control','./usr/lib/viteai-e039/binding.py','./usr/lib/viteai-e039/operator.pem']);
    assert.equal(measurements.e045A.previousDebSHA256,debSha);
    assert.equal(measurements.e045A.reviewZipSHA256,'7321704b4b5c800fdf08da610450fba4e53abfa5c4a391e4031ec19b6eecc5fc');
    assert.equal(measurements.production.decision,'hold');
    for(const flag of ['deployed','sent','authorizationVerified','observed','v2Enabled','vpsContacted','credentialsReceived','realGrantTested'])
      assert.equal(measurements.production[flag],false);
    assert(runtime['binding.py'].includes(candidatePin)&&!runtime['binding.py'].includes(testPin));
  }else assert.equal(measurements.mysql.synthetic,true);
  return runtime;
}

export function checkReceiver(dir=join(root,'artifacts/e045-platform')){
  const index=JSON.parse(signed(dir,'release-index.json','test-signing-public.pem',platformKey));
  assert.equal(index.from,'e042-90577ec204895ece92b71553');
  assert.match(index.releaseId,/^e045-[a-f0-9]{24}$/);
  assert.equal(index.operatorKey,testPin);
  assert.equal(index.productionOperatorKey,candidatePin);
  assert.equal(index.productionManifest,pilotManifest);
  assert.equal(index.productionDefault,'off');
  assert.equal(index.productionReady,false);
  assert.equal(index.origin,'https://mily.midimily.com:8447');
  assert.equal(index.archive,'mily-os-platform_0.1.0-alpha.1-test.e045_debian12_amd64.tar.gz');
  assert.equal(digest(signed(dir,index.archive,'test-signing-public.pem',platformKey,4194304)),index.sha256);
  return index;
}

export function auditDeliveries(){
  const dir=join(root,'artifacts/e045-platform');
  const index=checkReceiver(dir);
  assert.equal(index.releaseId,'e045-df40dd6ab274bb70ce35dc7b');
  const base=readPeer();
  const runtime=readPeer(join(root,'../vite-ai-site/output/deploy/viteai-e039-v1.8.1'),true);
  const candidate=runtime['operator.pem'];
  assert(!createPublicKey(candidate).equals(createPublicKey(base['operator.pem'])));
  const pins={
    senderInventory:revisedInventory,oldDeb:debSha,deb:revisedSha,test:testPin,production:candidatePin,
    manifest:pilotManifest,receiver:index.sha256,index:digest(signed(dir,'release-index.json','test-signing-public.pem',platformKey))};
  const {_sums,_signature,...inventory}=JSON.parse(execFileSync('python3',['-I','-B',join(root,'scripts/release/e045/inventory.py')],
    {input:JSON.stringify(pins),timeout:10000,maxBuffer:65536}));
  const pub=createPublicKey(bounded(join(dir,'test-signing-public.pem'),512));
  assert.equal(digest(pub.export({type:'spki',format:'der'})),platformKey);
  const sums=Buffer.from(_sums,'base64');
  assert.equal(digest(sums),index.inventory);
  assert(verify(null,sums,pub,Buffer.from(_signature,'base64')),'receiver inventory signature mismatch');
  return {candidate,index,runtime,inventory,priorPem:base['operator.pem'].toString('ascii')};
}

export function preparePeer(dir,revised=false){
  compareTest(manifest);
  const {index,runtime,candidate,inventory,priorPem}=revised?auditDeliveries():(()=>{
    const runtime=readPeer();
    return {index:checkIndex(),runtime,candidate:readCandidate(runtime['operator.pem'])};
  })();
  for(const [name,bytes] of Object.entries(runtime))
    writeFileSync(join(dir,name),bytes,{flag:'wx',mode:0o600});
  return {candidate,index,inventory,priorPem};
}
