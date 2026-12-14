import {readFileSync,writeFileSync,mkdirSync,cpSync,readdirSync,chmodSync,existsSync,realpathSync} from 'node:fs';
import {resolve,relative,dirname} from 'node:path';
import {createHash,sign,createPublicKey} from 'node:crypto';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {inventory,sha,json,demand,verifyKit,privateFile} from '../../../deploy/test-kit/policy.mjs';
import {storageContract} from '../../../deploy/source/sdk.mjs';
import {verifyRelease} from '../../../p0/alpha/release.mjs';

const [outArg,keyArg]=process.argv.slice(2);
demand(process.argv.length===4,'Usage: build-sdk.mjs new-output-directory private-signing-key');
const root=process.cwd(),out=resolve(outArg),keyPath=resolve(keyArg),key=readFileSync(privateFile(keyPath));
demand(!existsSync(out),'Output already exists');mkdirSync(out,{recursive:true,mode:0o700});
const dir=resolve(out,'mily-platform-sdk');mkdirSync(dir);
const index=json('.local/p0/alpha-build.json'),alpha=json('.local/p0/alpha-release.json'),app=verifyRelease(alpha.directory);
const report=json(resolve(index.output,'result.json'));demand(report.passed,'Kernel build evidence missing');
for(const [p,h] of Object.entries(index.patchHashes))demand(sha(p)===h,'Changed kernel input: '+p);
const baseline=json('config/upstream-baseline.json').commit;demand(index.baseline===baseline&&app.baseline===baseline,'Kernel baseline mismatch');
// Reuse only the kernel from the previously verified build, never the already built mily-os application.
for(const p of inventory(resolve(index.output,'bundle')).filter(p=>!p.endsWith('.map'))){
 const rel=relative(resolve(index.output,'bundle'),p);
 demand(sha(p)===app.files['bundle/'+rel],'Kernel differs from verified alpha release');
}
const copy=(from,to)=>{mkdirSync(dirname(resolve(dir,to)),{recursive:true});cpSync(from,resolve(dir,to),{recursive:true,dereference:true,errorOnExist:true,force:false})};
mkdirSync(resolve(dir,'kernel/bundle'),{recursive:true});
for(const p of inventory(resolve(index.output,'bundle')).filter(p=>!p.endsWith('.map')))copy(p,'kernel/bundle/'+relative(resolve(index.output,'bundle'),p));
for(const p of inventory(resolve(dir,'kernel/bundle')))demand(!p.endsWith('.map'),'Kernel SDK must omit source maps');
const backend=createRequire(resolve(index.checkout,'packages/workshop-backend/package.json'));
const {build}=await import(pathToFileURL(backend.resolve('esbuild')));
for(const [name,platform] of [['password-node','node'],['password-browser','browser']])await build({entryPoints:[resolve(index.checkout,'packages/workshop-frontend/src/passwordHash.ts')],outfile:resolve(dir,'kernel',name+'.mjs'),bundle:true,platform,format:'esm',target:platform==='node'?'node24':'es2022'});
await build({stdin:{contents:`export * from ${JSON.stringify(backend.resolve('jose'))}`,resolveDir:root},outfile:resolve(dir,'builder/jose.mjs'),bundle:true,platform:'node',format:'esm',target:'node24'});
copy(resolve(dirname(backend.resolve('esbuild')),'..'),'builder/esbuild');
const pins=json('config/source-build-inputs.json');
for(const [name,pin] of Object.entries(pins)){
 const archive=resolve('.local/source-inputs',name+'.tgz'),data=readFileSync(archive);
 demand(pin.integrity==='sha512-'+createHash('sha512').update(data).digest('base64'),'Input integrity mismatch');
 const dest=resolve(out,'input-'+name);mkdirSync(dest);
 execFileSync('python3',[resolve('deploy/source/sdk.py'),'unpack-input',archive,dest]);
 const pkg=resolve(dest,'package');demand(json(resolve(pkg,'package.json')).version===pin.version&&json(resolve(pkg,'package.json')).name===pin.package,'Unexpected input package');
 if(name==='node22'){copy(resolve(pkg,'bin/node'),'builder/node22/bin/node');copy(resolve(pkg,'LICENSE'),'licenses/Node22-LICENSE');}
 if(name==='pnpm')copy(pkg,'builder/pnpm');
 if(name==='esbuild'){const {rmSync}=await import('node:fs');rmSync(resolve(dir,'builder/esbuild/bin/esbuild'));copy(resolve(pkg,'bin/esbuild'),'builder/esbuild/bin/esbuild');}
}
mkdirSync(resolve(dir,'builder/bin'),{recursive:true});
writeFileSync(resolve(dir,'builder/bin/pnpm'),'#!/bin/sh\nbase=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)\nexec "$base/node22/bin/node" "$base/pnpm/bin/pnpm.cjs" "$@"\n',{mode:0o755});
const local=createRequire(resolve(root,'package.json')),dependencies=[];
for(const name of ['typescript','ajv','fast-deep-equal','fast-uri','json-schema-traverse','require-from-string']){
 const resolver=['typescript','ajv'].includes(name)?local:createRequire(local.resolve('ajv/package.json'));
 const pkg=realpathSync(dirname(resolver.resolve(name+'/package.json')));copy(pkg,'builder/node_modules/'+name);dependencies.push({name,version:json(resolve(pkg,'package.json')).version});
}
const kitInfo=json('.local/test-kits.json'),kit=kitInfo.packages.find(p=>p.role==='platform');verifyKit(kit.directory,resolve(kitInfo.directory,'test-signing-public.pem'));
for(const name of ['node','workerd'])copy(resolve(kit.directory,'bin',name),'runtime/bin/'+name);
copy(resolve(kit.directory,'licenses'),'licenses/upstream-build');copy(resolve(index.checkout,'LICENSE'),'kernel/UPSTREAM-LICENSE');
const contractInputs=[];
for(const p of [...inventory(resolve(index.checkout,'packages/workshop-backend/src/storage-schema')),resolve(index.checkout,'packages/workshop-backend/src/user.ts')].sort()){
 const rel='kernel/contract/'+relative(resolve(index.checkout,'packages/workshop-backend/src'),p);copy(p,rel);contractInputs.push(rel);
}
for(const p of inventory(dir))chmodSync(p,p.includes('/bin/')?0o755:0o644);
for(const p of ['runtime/bin/node','runtime/bin/workerd','builder/node22/bin/node','builder/esbuild/bin/esbuild']){const b=readFileSync(resolve(dir,p));demand(b.subarray(0,4).toString('hex')==='7f454c46'&&b[4]===2&&b.readUInt16LE(18)===62,'Expected amd64 ELF');}
const m={format:1,id:'e022-sdk-1',arch:'amd64',debian:'12',baseline,profile:app.profile,features:app.features,runtime:app.runtime,patchHashes:index.patchHashes,
 buildInputHashes:Object.fromEntries(['pnpm-lock.yaml','config/source-build-inputs.json','config/test-kit-runtimes.json'].map(p=>[p,sha(p)])),contractInputs,dependencies,
 kernelEvidence:{buildReportSha256:sha(resolve(index.output,'result.json')),alphaBuildId:app.buildId,bundleReused:true},inputs:pins,
 files:Object.fromEntries(inventory(dir).map(p=>[relative(dir,p),sha(p)]))};
const classes=['UserDurableObject','OverseerDurableObject','AdminSettings','PendingLogin','UserDirectoryDurableObject','AdminAuditDurableObject'];
demand(storageContract(root,dir,m,classes)===app.compatibility.storageContract,'SDK contract differs from E021');
const bytes=Buffer.from(JSON.stringify(m,null,2)+'\n');writeFileSync(resolve(dir,'sdk.json'),bytes);writeFileSync(resolve(dir,'sdk.json.sig'),sign(null,bytes,key));
const publicKey=createPublicKey(key),pub=publicKey.export({type:'spki',format:'pem'}),fingerprint=createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('hex');
writeFileSync(resolve(out,'sdk-public.pem'),pub);
const name='mily-platform-sdk_e022-1_linux_amd64.tar.gz',archive=resolve(out,name);
execFileSync('python3',['scripts/release/archive.py',out,'mily-platform-sdk',archive]);writeFileSync(archive+'.sig',sign(null,readFileSync(archive),key));
const lock={format:1,id:m.id,arch:m.arch,debian:m.debian,repository:'midimily/mily-os',tag:'platform-sdk-e022-1',asset:name,sha256:sha(archive),manifestSha256:sha(resolve(dir,'sdk.json')),publicKeyFingerprintSha256DER:fingerprint};
writeFileSync('config/platform-build-lock.json',JSON.stringify(lock,null,2)+'\n');
writeFileSync(resolve(out,'sdk-index.json'),JSON.stringify({directory:dir,archive,lock,bytes:readFileSync(archive).length},null,2)+'\n');
console.log(JSON.stringify({directory:dir,archive,fingerprint,storageContractPreserved:true}));
