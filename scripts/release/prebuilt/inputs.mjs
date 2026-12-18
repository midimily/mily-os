import {readFileSync} from 'node:fs';
import {resolve,relative} from 'node:path';
import {createPublicKey,createHash,verify} from 'node:crypto';
import {demand,sha,json,inventory,regular,directory} from '../../../deploy/test-kit/policy.mjs';

export const VERSION='0.1.0-alpha.1-test.e024';
export const PROFILE='e024-small-vps-trial';
export const sourcePath=p=>typeof p==='string'&&/^[A-Za-z0-9_.\/-]+$/.test(p)&&!p.startsWith('/')&&!p.split('/').some(s=>!s||s==='.'||s==='..');
export function assertSourceHashes(root,hashes){
 demand(hashes&&typeof hashes==='object'&&!Array.isArray(hashes)&&Object.keys(hashes).length>0,'Missing build source hashes');
 for(const [p,h] of Object.entries(hashes)){
  demand(sourcePath(p)&&/^[a-f0-9]{64}$/.test(h),'Invalid build source entry');
  demand(sha(regular(resolve(root,p)))===h,'Source changed after preparation: '+p);
 }
}
export function recipeInputs(root){
 const dirs=['deploy/test-kit','deploy/prebuilt','deploy/alpha/examples','p0/storage'];
 const files=dirs.flatMap(p=>inventory(resolve(root,p))).concat([
  'config/platform-build-lock.json','config/upstream-baseline.json','config/test-kit-runtimes.json',
  'config/source-build-inputs.json','pnpm-lock.yaml','.node-version','package.json',
  'deploy/source/sdk.mjs','scripts/lib/foundation.mjs','scripts/release/archive.py','scripts/p0/alpha-build.mjs',
  'scripts/release/prebuilt/build.mjs','scripts/release/prebuilt/inputs.mjs',
  'docs/releases/VPS_PREBUILT_RUNBOOK.md',
 ].map(p=>resolve(root,p)));
 return Object.fromEntries([...new Set(files)].sort().map(p=>[relative(root,p),sha(p)]));
}
export function applicationInputs(root){
 const dirs=['p0/alpha','p0/collector','p0/upstream-alpha','p0/identity','packages/monitoring-domain/src','packages/monitoring-contracts/src'];
 const files=dirs.flatMap(p=>inventory(resolve(root,p))).concat(['scripts/p0/alpha-build.mjs','scripts/p0/revocation-build.mjs','p0/browser/policy.mjs','p0/platform/self-check.mjs','scripts/p0/alpha-check.mjs','scripts/p0/lab-runner.mjs'].map(p=>resolve(root,p)));
 return Object.fromEntries(files.map(p=>[relative(root,p),sha(p)]));
}
export const deploymentInput=p=>p.startsWith('deploy/test-kit/')||p==='deploy/prebuilt/vps.py'||p==='scripts/release/prebuilt/build.mjs'||p==='scripts/release/prebuilt/inputs.mjs'||p==='docs/releases/VPS_PREBUILT_RUNBOOK.md';
/** Refresh may change deployment tooling, never the inputs to reused compiler outputs. */
export function assertRefreshSources(root,compiledHashes,priorHashes,requiredHashes){
 assertSourceHashes(root,compiledHashes);
 demand(priorHashes&&typeof priorHashes==='object'&&!Array.isArray(priorHashes),'Missing prior build source inventory');
 for(const [p,h] of Object.entries(compiledHashes))demand(priorHashes[p]===h,'Prior source inventory omitted or changed compiled source: '+p);
 const unchanged=Object.fromEntries(Object.entries(priorHashes).filter(([p])=>!deploymentInput(p)));
 assertSourceHashes(root,unchanged);
 for(const [p,h] of Object.entries(requiredHashes))if(!deploymentInput(p))demand(priorHashes[p]===h,'Unchanged build input missing or changed: '+p);
}
/** Authenticate an older E024 package without applying today's resource profile. */
export function verifyRefreshInput(dir,key){
 directory(dir);const raw=readFileSync(regular(resolve(dir,'SHA256SUMS'))),pub=readFileSync(regular(key));
 demand(verify(null,raw,pub,readFileSync(regular(resolve(dir,'SHA256SUMS.sig')))),'Untrusted refresh input signature');
 const entries=raw.toString().trimEnd().split('\n').map(line=>{const m=/^([a-f0-9]{64})  ([A-Za-z0-9_.\/-]+)$/.exec(line);demand(m&&sourcePath(m[2]),'Invalid refresh checksum path');return [m[2],m[1]]});
 demand(new Set(entries.map(([p])=>p)).size===entries.length,'Duplicate refresh checksum path');
 const actual=inventory(dir).map(p=>relative(dir,p)).filter(p=>!['SHA256SUMS','SHA256SUMS.sig'].includes(p)).sort();
 demand(JSON.stringify(actual)===JSON.stringify(entries.map(([p])=>p).sort()),'Refresh input inventory mismatch');
 for(const [p,h] of entries)demand(sha(resolve(dir,p))===h,'Refresh input checksum mismatch: '+p);
 const manifest=json(resolve(dir,'kit.json'));
 demand(manifest.format===1&&manifest.role==='platform'&&manifest.arch==='amd64'&&manifest.debian==='12'&&manifest.version===VERSION&&manifest.targetVersion==='0.1.0-alpha.1'&&manifest.trust==='prebuilt-test'&&manifest.resourceProfile===PROFILE&&/^e024-[a-f0-9]{24}$/.test(manifest.releaseId)&&manifest.productionReady===false&&manifest.queueSchema===1,'Unsupported refresh input');
 demand(manifest.compatibility?.resourcePolicy===sha(resolve(dir,'tools/trial-resources.json')),'Old resource policy integrity mismatch');
 return {manifest,files:Object.fromEntries(entries),checksumManifestSha256:createHash('sha256').update(raw).digest('hex'),signatureSha256:sha(resolve(dir,'SHA256SUMS.sig')),signerFingerprintSha256DER:createHash('sha256').update(createPublicKey(pub).export({type:'spki',format:'der'})).digest('hex')};
}
/** Authenticate the SDK manifest, then match each shipped SDK byte to it. */
export function verifySDKSubset(candidate,lock){
 const sdk=resolve(candidate,'build-inputs'),pub=readFileSync(regular(resolve(sdk,'sdk-public.pem')));
 const fingerprint=createHash('sha256').update(createPublicKey(pub).export({type:'spki',format:'der'})).digest('hex');
 demand(fingerprint===lock.publicKeyFingerprintSha256DER,'SDK public key fingerprint mismatch');
 const raw=readFileSync(regular(resolve(sdk,'sdk.json')));
 demand(sha(resolve(sdk,'sdk.json'))===lock.manifestSha256,'SDK manifest mismatch');
 demand(verify(null,raw,pub,readFileSync(regular(resolve(sdk,'sdk.json.sig')))),'SDK signature mismatch');
 const m=JSON.parse(raw);
 demand(m.format===1&&m.id===lock.id&&m.arch==='amd64'&&m.debian==='12','Unsupported SDK identity');
 const expected={};
 for(const [p,h] of Object.entries(m.files)){
  if(p.startsWith('runtime/bin/'))expected['bin/'+p.slice('runtime/bin/'.length)]=h;
  if(p.startsWith('licenses/'))expected[p]=h;
  if(p.startsWith('kernel/bundle/'))expected['app/bundle/'+p.slice('kernel/bundle/'.length)]=h;
 }
 expected['app/UPSTREAM-LICENSE']=m.files['kernel/UPSTREAM-LICENSE'];
 const actual=['bin','licenses','app/bundle'].flatMap(p=>inventory(resolve(candidate,p))).map(p=>relative(candidate,p)).concat('app/UPSTREAM-LICENSE').sort();
 demand(JSON.stringify(actual)===JSON.stringify(Object.keys(expected).sort()),'SDK runtime, kernel or license inventory mismatch');
 for(const p of actual)demand(/^[a-f0-9]{64}$/.test(expected[p])&&sha(resolve(candidate,p))===expected[p],'SDK payload mismatch: '+p);
 return m;
}
export function verifyPayload(candidate){
 const payload=json(resolve(candidate,'payload.json'));
 demand(payload.format===1&&payload.kind==='unsigned-prebuilt-candidate'&&payload.files&&typeof payload.files==='object','Invalid candidate inventory');
 const actual=inventory(candidate).map(p=>relative(candidate,p)).filter(p=>p!=='payload.json').sort();
 demand(JSON.stringify(actual)===JSON.stringify(Object.keys(payload.files).sort()),'Candidate inventory mismatch');
 for(const p of actual)demand(sourcePath(p)&&sha(resolve(candidate,p))===payload.files[p],'Candidate checksum mismatch: '+p);
 return payload;
}
