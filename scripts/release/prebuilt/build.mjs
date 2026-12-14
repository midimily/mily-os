import {readFileSync,writeFileSync,mkdirSync,cpSync,existsSync,chmodSync} from 'node:fs';
import {resolve,relative,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash,createPublicKey,sign} from 'node:crypto';
import {demand,sha,json,inventory,directory,privateFile,verifyKit} from '../../../deploy/test-kit/policy.mjs';
import {verifySDK,checkSDKSource} from '../../../deploy/source/sdk.mjs';
import {verifyRelease} from '../../../p0/alpha/release.mjs';
import {VERSION,PROFILE,assertSourceHashes,recipeInputs,applicationInputs,assertRefreshSources,verifyRefreshInput,verifySDKSubset,verifyPayload} from './inputs.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');
const args=process.argv.slice(2),mode=args.shift();
demand(['prepare','refresh','seal'].includes(mode)&&args.length===3,'Usage: build.mjs prepare SDK sdk-public-key new-candidate | refresh signed-package trusted-public-key new-candidate | seal candidate private-signing-key new-delivery');
process.chdir(root);process.umask(0o077);
const write=(p,v)=>writeFileSync(p,typeof v==='string'||Buffer.isBuffer(v)?v:JSON.stringify(v,null,2)+'\n',{flag:'wx',mode:0o600});
const newDirectory=p=>{directory(dirname(p));demand(!existsSync(p),'Output exists; choose a new directory');mkdirSync(p,{mode:0o700})};
const copy=(from,to)=>{mkdirSync(dirname(to),{recursive:true});cpSync(from,to,{recursive:true,errorOnExist:true,force:false})};
const lock=json(resolve(root,'config/platform-build-lock.json'));

if(mode==='prepare'){
 const [sdkArg,pubArg,outArg]=args,sdk=directory(resolve(sdkArg)),pub=resolve(pubArg),out=resolve(outArg);
 demand(process.platform==='linux'&&process.arch==='x64'&&process.version==='v24.19.0'&&process.getuid()!==0,'Prepare in a non-root Linux amd64 development environment with SDK Node 24.19.0');
 const sdkManifest=verifySDK(sdk,pub,lock);checkSDKSource(root,sdkManifest);
 const sourceHashes=recipeInputs(root);newDirectory(out);
 // Compile on the development host only. The target receives no SDK or build tools.
 const env={PATH:resolve(sdk,'runtime/bin')+':/usr/bin:/bin',LANG:'C.UTF-8',HOME:out,ESBUILD_BINARY_PATH:resolve(sdk,'builder/esbuild/bin/esbuild')};
 execFileSync(process.execPath,[resolve(root,'scripts/p0/alpha-build.mjs'),'--sdk',sdk,'--key',pub,'--out',resolve(out,'app')],{cwd:root,env,stdio:'inherit',timeout:300000});
 const app=verifyRelease(resolve(out,'app'));
 for(const name of ['node','workerd'])copy(resolve(sdk,'runtime/bin',name),resolve(out,'bin',name));
 copy(resolve(sdk,'licenses'),resolve(out,'licenses'));
 for(const name of ['install.sh','verify.sh'])copy(resolve(root,'deploy/test-kit',name),resolve(out,name));
 for(const name of ['manage.mjs','policy.mjs','resources.mjs','resources.json','trial-resources.mjs','trial-resources.json'])copy(resolve(root,'deploy/test-kit',name),resolve(out,'tools',name));
 process.env.ESBUILD_BINARY_PATH=resolve(sdk,'builder/esbuild/bin/esbuild');
 const {build}=await import(pathToFileURL(resolve(sdk,'builder/esbuild/lib/main.js')));
 await build({entryPoints:[resolve(root,'p0/collector/client.mjs')],outfile:resolve(out,'tools/collector-config.mjs'),bundle:true,platform:'node',format:'esm',target:'node24'});
 copy(resolve(root,'deploy/test-kit/examples'),resolve(out,'examples'));
 copy(resolve(root,'deploy/alpha/examples'),resolve(out,'examples/application'));
 // Trial package defaults are loopback-only; user-controlled production inputs are absent.
 writeFileSync(resolve(out,'examples/site.json'),JSON.stringify({origin:'https://127.0.0.1:18443',listenHost:'127.0.0.1',port:18443,kernelPort:13011},null,2)+'\n');
 copy(resolve(root,'deploy/prebuilt/vps.py'),resolve(out,'vps.py'));
 copy(resolve(root,'docs/releases/VPS_PREBUILT_RUNBOOK.md'),resolve(out,'VPS_PREBUILT_RUNBOOK.md'));
 for(const name of ['sdk.json','sdk.json.sig'])copy(resolve(sdk,name),resolve(out,'build-inputs',name));
 copy(pub,resolve(out,'build-inputs/sdk-public.pem'));
 write(resolve(out,'build-inputs/sdk-lock.json'),lock);
 const allSourceHashes={...app.sourceHashes,...app.patchHashes,...sourceHashes};assertSourceHashes(root,allSourceHashes);
 const payloadHashes=Object.fromEntries(inventory(out).map(p=>[relative(out,p),sha(p)]));
 const releaseId='e024-'+createHash('sha256').update(JSON.stringify({version:VERSION,files:payloadHashes,sourceHashes:allSourceHashes})).digest('hex').slice(0,24);
 write(resolve(out,'provenance.json'),{format:1,kind:'precompiled-platform-test',source:{kind:'content-addressed-working-tree-inputs',sourceHashes:allSourceHashes},sdk:{id:lock.id,manifestSha256:lock.manifestSha256,archiveSha256:lock.sha256},build:{platform:process.platform,arch:process.arch,node:process.version,applicationRebuilt:true,collectorConfigRebuilt:true,rootCheck:'run separately; no result inferred by packaging'},limitations:['Native VPS capacity and systemd execution require separate evidence','Read the signed resource policy; this is a bounded supervised trial, not an unattended deployment'],capacityValidated:false});
 write(resolve(out,'kit.json'),{format:1,role:'platform',arch:'amd64',debian:'12',version:VERSION,targetVersion:'0.1.0-alpha.1',releaseId,runtime:app.runtime,compatibility:{...app.compatibility,resourcePolicy:sha(resolve(out,'tools/trial-resources.json'))},queueSchema:1,alphaBuildId:app.buildId,productionReady:false,trust:'prebuilt-test',resourceProfile:PROFILE});
 write(resolve(out,'payload.json'),{format:1,kind:'unsigned-prebuilt-candidate',files:Object.fromEntries(inventory(out).map(p=>[relative(out,p),sha(p)]))});
 for(const p of inventory(out))chmodSync(p,p.includes('/bin/')||p.endsWith('.sh')?0o755:0o644);
 verifyPayload(out);verifySDKSubset(out,lock);
 console.log(JSON.stringify({candidate:out,releaseId,version:VERSION,signed:false,next:'Run tests, then seal on the signing host; do not install the unsigned candidate'}));
}else if(mode==='refresh'){
 const [inputArg,pubArg,outArg]=args,input=directory(resolve(inputArg)),pub=resolve(pubArg),out=resolve(outArg);
 const trusted=verifyRefreshInput(input,pub),old=trusted.manifest,sdkManifest=verifySDKSubset(input,lock);
 checkSDKSource(root,sdkManifest);
 demand(JSON.stringify(json(resolve(input,'build-inputs/sdk-lock.json')))===JSON.stringify(lock),'Refresh SDK lock changed');
 const app=verifyRelease(resolve(input,'app')),prior=json(resolve(input,'provenance.json'));
 const currentApplication=applicationInputs(root),currentRecipe=recipeInputs(root);
 demand(JSON.stringify(Object.keys(app.sourceHashes).sort())===JSON.stringify(Object.keys(currentApplication).sort()),'Compiled application source inventory changed; rebuild required');
 for(const [p,h] of Object.entries(currentApplication))demand(app.sourceHashes[p]===h,'Compiled application source changed; rebuild required: '+p);
 demand(JSON.stringify(Object.entries(app.patchHashes).sort())===JSON.stringify(Object.entries(sdkManifest.patchHashes).sort())&&app.baseline===sdkManifest.baseline,'Compiled kernel source identity mismatch');
 demand(JSON.stringify(old.runtime)===JSON.stringify(app.runtime)&&old.alphaBuildId===app.buildId&&JSON.stringify(old.compatibility)===JSON.stringify({...app.compatibility,resourcePolicy:sha(resolve(input,'tools/trial-resources.json'))}),'Compiled application/kit identity mismatch');
 const compiledHashes={...app.sourceHashes,...app.patchHashes};
 assertRefreshSources(root,compiledHashes,prior.source?.sourceHashes,{...currentApplication,...currentRecipe});
 // The old publisher signature authenticates the exact compiler output. These
 // bytes are reused only after every compiler input has been checked unchanged.
 const reused={};newDirectory(out);
 for(const name of ['app','bin','licenses','build-inputs']){
  copy(resolve(input,name),resolve(out,name));
  for(const p of inventory(resolve(input,name)))reused[relative(input,p)]=trusted.files[relative(input,p)];
 }
 copy(resolve(input,'tools/collector-config.mjs'),resolve(out,'tools/collector-config.mjs'));
 reused['tools/collector-config.mjs']=trusted.files['tools/collector-config.mjs'];
 for(const name of ['install.sh','verify.sh'])copy(resolve(root,'deploy/test-kit',name),resolve(out,name));
 for(const name of ['manage.mjs','policy.mjs','resources.mjs','resources.json','trial-resources.mjs','trial-resources.json'])copy(resolve(root,'deploy/test-kit',name),resolve(out,'tools',name));
 copy(resolve(root,'deploy/test-kit/examples'),resolve(out,'examples'));copy(resolve(root,'deploy/alpha/examples'),resolve(out,'examples/application'));
 writeFileSync(resolve(out,'examples/site.json'),JSON.stringify({origin:'https://127.0.0.1:18443',listenHost:'127.0.0.1',port:18443,kernelPort:13011},null,2)+'\n');
 copy(resolve(root,'deploy/prebuilt/vps.py'),resolve(out,'vps.py'));copy(resolve(root,'docs/releases/VPS_PREBUILT_RUNBOOK.md'),resolve(out,'VPS_PREBUILT_RUNBOOK.md'));
 const allSourceHashes={...compiledHashes,...currentRecipe};assertSourceHashes(root,allSourceHashes);
 // Re-verify the source signature after copying so a concurrent mutation cannot
 // silently substitute one of the reused files between validation and copy.
 const confirmed=verifyRefreshInput(input,pub);demand(confirmed.checksumManifestSha256===trusted.checksumManifestSha256,'Refresh source changed while copying');
 for(const [p,h] of Object.entries(reused))demand(sha(resolve(out,p))===h,'Reused output checksum mismatch: '+p);
 const payloadHashes=Object.fromEntries(inventory(out).map(p=>[relative(out,p),sha(p)]));
 const releaseId='e024-'+createHash('sha256').update(JSON.stringify({version:VERSION,files:payloadHashes,sourceHashes:allSourceHashes,reusedFrom:old.releaseId})).digest('hex').slice(0,24);
 write(resolve(out,'provenance.json'),{format:1,kind:'precompiled-platform-test',source:{kind:'content-addressed-working-tree-inputs',sourceHashes:allSourceHashes},sdk:{id:lock.id,manifestSha256:lock.manifestSha256,archiveSha256:lock.sha256},build:{platform:process.platform,arch:process.arch,node:process.version,applicationRebuilt:false,collectorConfigRebuilt:false,applicationSourceUnchanged:true,rootCheck:'run separately; no result inferred by packaging'},reuse:{releaseId:old.releaseId,checksumManifestSha256:trusted.checksumManifestSha256,checksumSignatureSha256:trusted.signatureSha256,publisherFingerprintSha256DER:trusted.signerFingerprintSha256DER,appBuildId:app.buildId,priorProvenanceSha256:trusted.files['provenance.json'],files:reused},limitations:['Deployment policy refreshed; runtime validation is not inherited from the previous package','Native VPS and long-term capacity require operator evidence'],capacityValidated:false});
 write(resolve(out,'kit.json'),{...old,releaseId,compatibility:{...app.compatibility,resourcePolicy:sha(resolve(out,'tools/trial-resources.json'))}});
 write(resolve(out,'payload.json'),{format:1,kind:'unsigned-prebuilt-candidate',files:Object.fromEntries(inventory(out).map(p=>[relative(out,p),sha(p)]))});
 for(const p of inventory(out))chmodSync(p,p.includes('/bin/')||p.endsWith('.sh')?0o755:0o644);
 verifyPayload(out);verifySDKSubset(out,lock);verifyRelease(resolve(out,'app'));
 console.log(JSON.stringify({candidate:out,releaseId,version:VERSION,signed:false,applicationRebuilt:false,collectorConfigRebuilt:false,reusedFrom:old.releaseId,next:'Seal on the signing host; runtime validation remains separate'}));
}else{
 const [inputArg,keyArg,outArg]=args,input=directory(resolve(inputArg)),keyPath=resolve(keyArg),out=resolve(outArg);
 demand(!keyPath.startsWith(input+'/')&&!keyPath.startsWith(out+'/'),'Signing private key must stay outside deliverables');
 const key=readFileSync(privateFile(keyPath)),pub=createPublicKey(key),publicPem=pub.export({type:'spki',format:'pem'});
 const fingerprint=createHash('sha256').update(pub.export({type:'spki',format:'der'})).digest('hex');
 verifyPayload(input);const sdkManifest=verifySDKSubset(input,lock);checkSDKSource(root,sdkManifest);
 demand(JSON.stringify(json(resolve(input,'build-inputs/sdk-lock.json')))===JSON.stringify(lock),'Candidate SDK lock changed');
 const app=verifyRelease(resolve(input,'app')),provenance=json(resolve(input,'provenance.json'));
 assertSourceHashes(root,{...app.sourceHashes,...app.patchHashes});
 assertSourceHashes(root,provenance.source?.sourceHashes);
 const required={...app.sourceHashes,...app.patchHashes,...recipeInputs(root)};
 demand(JSON.stringify(Object.keys(required).sort())===JSON.stringify(Object.keys(provenance.source.sourceHashes).sort()),'Incomplete candidate source inventory');
 const m=json(resolve(input,'kit.json'));
 demand(m.version===VERSION&&m.resourceProfile===PROFILE&&m.trust==='prebuilt-test'&&m.compatibility.resourcePolicy===sha(resolve(input,'tools/trial-resources.json')),'Wrong candidate version or resource policy');
 newDirectory(out);
 const basename=`mily-os-platform_${VERSION}_linux_amd64`,dir=resolve(out,basename);copy(input,dir);
 const sums=inventory(dir).map(p=>`${sha(p)}  ${relative(dir,p)}`).sort().join('\n')+'\n';
 write(resolve(dir,'SHA256SUMS'),sums);write(resolve(dir,'SHA256SUMS.sig'),sign(null,Buffer.from(sums),key));
 write(resolve(out,'test-signing-public.pem'),publicPem);
 verifyKit(dir,resolve(out,'test-signing-public.pem'));
 for(const p of inventory(dir))chmodSync(p,p.includes('/bin/')||p.endsWith('.sh')?0o755:0o644);
 const archive=resolve(out,basename+'.tar.gz');
 execFileSync('python3',[resolve(root,'scripts/release/archive.py'),out,basename,archive],{timeout:180000});
 write(archive+'.sig',sign(null,readFileSync(archive),key));
 for(const name of ['vps.py','VPS_PREBUILT_RUNBOOK.md'])copy(resolve(dir,name),resolve(out,name));
 const index={format:1,releaseId:m.releaseId,version:VERSION,kind:'prebuilt-small-vps-trial',package:basename,archive:basename+'.tar.gz',archiveSha256:sha(archive),publicKeyFingerprintSha256DER:fingerprint,resourceProfile:PROFILE,resourcePolicy:json(resolve(input,'tools/trial-resources.json')),capacityValidated:false,productionReady:false,sourceProvenance:'Package provenance.json; SDK signature and content hashes retained',artifactBuilt:true,runtimeValidation:'See separately recorded E024 acceptance; packaging does not claim deployment success'};
 write(resolve(out,'release-index.json'),index);
 // Cover every sidecar, including the root-operated helper, before its execution.
 const sidecars=['test-signing-public.pem',basename+'.tar.gz',basename+'.tar.gz.sig','vps.py','VPS_PREBUILT_RUNBOOK.md','release-index.json'];
 const outerSums=sidecars.map(p=>`${sha(resolve(out,p))}  ${p}`).sort().join('\n')+'\n';
 write(resolve(out,'SHA256SUMS'),outerSums);write(resolve(out,'SHA256SUMS.sig'),sign(null,Buffer.from(outerSums),key));
 console.log(JSON.stringify({directory:out,...index}));
}
