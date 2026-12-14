import {readFileSync,writeFileSync,mkdirSync,cpSync,existsSync} from 'node:fs';
import {resolve,relative} from 'node:path';
import {createHash,verify,createPublicKey} from 'node:crypto';
import {demand,inventory,sha,json,directory} from '../test-kit/policy.mjs';

export const sdkFingerprint = key => createHash('sha256').update(createPublicKey(readFileSync(key)).export({type:'spki',format:'der'})).digest('hex');
export function verifySDK(dir,key,lock){
 directory(dir);
 demand(lock.format===1&&lock.arch==='amd64'&&lock.debian==='12','Unsupported SDK lock');
 demand(sdkFingerprint(key)===lock.publicKeyFingerprintSha256DER,'SDK public key fingerprint mismatch');
 const bytes=readFileSync(resolve(dir,'sdk.json'));
 demand(verify(null,bytes,readFileSync(key),readFileSync(resolve(dir,'sdk.json.sig'))),'SDK signature invalid');
 demand(sha(resolve(dir,'sdk.json'))===lock.manifestSha256,'SDK manifest does not match source lock');
 const m=JSON.parse(bytes);
 demand(m.format===1&&m.id===lock.id&&m.arch==='amd64'&&m.debian==='12','SDK identity mismatch');
 const actual=inventory(dir).map(p=>relative(dir,p)).filter(p=>!['sdk.json','sdk.json.sig'].includes(p)).sort();
 demand(JSON.stringify(actual)===JSON.stringify(Object.keys(m.files).sort()),'SDK file inventory mismatch');
 for(const p of actual)demand(sha(resolve(dir,p))===m.files[p],'SDK file mismatch: '+p);
 return m;
}
export function checkSDKSource(root,m){
 demand(json(resolve(root,'config/upstream-baseline.json')).commit===m.baseline,'SDK upstream mismatch');
 for(const [p,h] of Object.entries({...m.patchHashes,...m.buildInputHashes}))demand(sha(resolve(root,p))===h,'SDK source mismatch: '+p);
 const pkg=json(resolve(root,'package.json'));
 const expected=Object.fromEntries(m.dependencies.filter(d=>['typescript','ajv'].includes(d.name)).map(d=>[d.name,d.version]));
 demand(Object.keys(pkg.dependencies??{}).length===0&&Object.keys(pkg.devDependencies??{}).length===2&&Object.entries(expected).every(([n,v])=>pkg.devDependencies[n]===v),'SDK root dependencies mismatch');
 demand(pkg.packageManager==='pnpm@'+m.inputs.pnpm.version&&readFileSync(resolve(root,'.node-version'),'utf8').trim()===m.inputs.node22.version,'SDK root toolchain mismatch');
}
export function storageContract(root,sdk,m,classes){
 // Preserve the E021 ordering: upstream storage-schema + user, then local collector + identity.
 const digest=createHash('sha256');
 for(const p of m.contractInputs)digest.update(readFileSync(resolve(sdk,p)));
 for(const p of ['p0/collector/receiver.mjs','p0/identity/monitoring-store.mjs','p0/identity/store.mjs'])digest.update(readFileSync(resolve(root,p)));
 digest.update(classes.join('|'));return digest.digest('hex');
}
export function prepareRootDependencies(root,sdk){
 demand(!existsSync(resolve(root,'node_modules')),'Use a fresh source directory without node_modules');
 cpSync(resolve(sdk,'builder/node_modules'),resolve(root,'node_modules'),{recursive:true,errorOnExist:true,force:false});
 mkdirSync(resolve(root,'node_modules/.bin'));
 writeFileSync(resolve(root,'node_modules/.bin/tsc'),'#!/bin/sh\nexec node "$(dirname "$0")/../typescript/bin/tsc" "$@"\n',{mode:0o755,flag:'wx'});
}
