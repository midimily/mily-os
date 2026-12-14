import {resolve,dirname,relative} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {readFileSync,writeFileSync,mkdirSync,cpSync,existsSync,chmodSync,rmSync,readdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {verifySDK,checkSDKSource,prepareRootDependencies} from '../../../deploy/source/sdk.mjs';
import {demand,json,sha,inventory,checkHost,parseOS,directory,privateFile,regular} from '../../../deploy/test-kit/policy.mjs';
import {assertPlatformMemory} from '../../../deploy/test-kit/resources.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');
const args=process.argv.slice(2),assembling=args[0]==='--assemble';
demand(assembling?args.length===2:args.length===3,'Usage: build-platform.mjs SDK public-key new-output');
demand(process.platform==='linux'&&process.getuid()!==0,'Non-root Linux build required');
checkHost('platform',parseOS(readFileSync('/etc/os-release','utf8')),process.arch);
// This private handoff records one local build, not a publisher trust boundary.
// Only the successful check command renames it to the assembler's input name.
const state=assembling?json(privateFile(resolve(args[1]))):null;
if(state)demand(state.format===1&&state.root===root,'Invalid build handoff');
const [sdkArg,keyArg,outArg]=state?[state.sdk,state.key,state.out]:args;
const sdk=directory(resolve(sdkArg)),key=resolve(keyArg),out=resolve(outArg),lock=json(resolve(root,'config/platform-build-lock.json'));
const pending=resolve(out,'.build-pending.json'),checked=resolve(out,'.build-checked.json');
if(assembling)demand(resolve(args[1])===checked&&!existsSync(pending)&&directory(out),'Root checks must finish before assembly');
// sudo keeps the caller's cwd, which may be /root. esbuild captures cwd when
// imported and passes it to spawn; an inaccessible cwd also produces EACCES.
process.chdir(root);
if(assembling)demand(state.resources?.phase==='build'&&state.resources.admitted===true&&state.resources.capacityValidated===false,'Invalid build memory admission handoff');
const resources=assembling?state.resources:assertPlatformMemory(undefined,{phase:'build'});
if(!assembling)console.log(JSON.stringify({phase:'build-preflight',resources}));
const m=verifySDK(sdk,key,lock);checkSDKSource(root,m);
demand(process.version==='v'+m.runtime.node,'Pinned Node runtime required');
if(!assembling)demand(!existsSync(out)&&directory(dirname(out)),'Choose a new output in an existing real parent');
let source;
if(existsSync(resolve(root,'SOURCE.json'))){
 source=json(resolve(root,'SOURCE.json'));
 demand(source.format===1&&source.files&&source.kind==='working-tree-snapshot','Invalid source snapshot');
 for(const [p,h]of Object.entries(source.files)){demand(!p.startsWith('/')&&!p.split('/').includes('..'),'Unsafe source path');demand(sha(resolve(root,p))===h,'Changed source snapshot: '+p)}
 // No unlisted files can supply code or package-manager configuration.
 // TypeScript and the pinned dependency preparation create only these root directories.
 // Original source files are hashed again after checks; new source/config files still fail.
 const actual=readdirSync(root,{withFileTypes:true})
  .filter(e=>!(assembling&&['node_modules','dist'].includes(e.name)))
  .flatMap(e=>e.isDirectory()?inventory(resolve(root,e.name)):[regular(resolve(root,e.name))])
  .map(p=>relative(root,p)).filter(p=>p!=='SOURCE.json').sort();
 demand(JSON.stringify(actual)===JSON.stringify(Object.keys(source.files).sort()),'Use an untouched source snapshot');
 source={kind:source.kind,baseRevision:source.baseRevision,dirty:source.dirty,manifestSha256:sha(resolve(root,'SOURCE.json'))};
}else{
 const git=args=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
 demand(!git(['status','--porcelain','--untracked-files=normal']),'Commit source changes or use an explicitly recorded source snapshot');
 source={kind:'git',revision:git(['rev-parse','HEAD']),dirty:false};
}
const env={PATH:resolve(sdk,'builder/node22/bin')+':'+resolve(sdk,'builder/bin')+':/usr/bin:/bin',HOME:out,LANG:'C.UTF-8',CI:'true',COREPACK_ENABLE_NETWORK:'0',PNPM_DISABLE_SELF_UPDATE_CHECK:'true'};
if(!assembling){
 demand(typeof process.execve==='function','Pinned runtime must support process replacement');
 mkdirSync(out,{mode:0o700});prepareRootDependencies(root,sdk);
 writeFileSync(pending,JSON.stringify({format:1,root,sdk,key,out,source,resources})+'\n',{mode:0o600,flag:'wx'});
 // Release this Node heap during pnpm/TypeScript/tests. Paths are shell positional
 // arguments, never interpolated code, and a failed/timed-out check cannot assemble.
 const command='set -eu\n/usr/bin/timeout --kill-after=10s 900s "$1" check\nmv -- "$4" "$5"\nexec "$2" "$3" --assemble "$5"';
 process.execve('/bin/sh',['sh','-c',command,'mily-build-check',resolve(sdk,'builder/bin/pnpm'),resolve(sdk,'runtime/bin/node'),fileURLToPath(import.meta.url),pending,checked],env);
 throw Error('Process replacement unexpectedly returned');
}
demand(JSON.stringify(source)===JSON.stringify(state.source),'Source changed while root checks ran');
const kit=resolve(out,'mily-os-platform'),app=resolve(kit,'app');mkdirSync(kit);
execFileSync(resolve(sdk,'runtime/bin/node'),[resolve(root,'scripts/p0/alpha-build.mjs'),'--sdk',sdk,'--key',key,'--out',app],{cwd:root,env,stdio:'inherit',timeout:300000});
const copy=(from,to)=>{mkdirSync(dirname(resolve(kit,to)),{recursive:true});cpSync(from,resolve(kit,to),{recursive:true,errorOnExist:true,force:false})};
for(const name of ['node','workerd'])copy(resolve(sdk,'runtime/bin',name),'bin/'+name);
for(const name of ['install.sh','verify.sh'])copy(resolve(root,'deploy/test-kit',name),name);
for(const name of ['manage.mjs','policy.mjs','resources.mjs','resources.json','trial-resources.mjs','trial-resources.json'])copy(resolve(root,'deploy/test-kit',name),'tools/'+name);
process.env.ESBUILD_BINARY_PATH=resolve(sdk,'builder/esbuild/bin/esbuild');
const {build}=await import(pathToFileURL(resolve(sdk,'builder/esbuild/lib/main.js')));
await build({entryPoints:[resolve(root,'p0/collector/client.mjs')],outfile:resolve(kit,'tools/collector-config.mjs'),bundle:true,platform:'node',format:'esm',target:'node24'});
copy(resolve(sdk,'licenses'),'licenses');copy(resolve(root,'deploy/test-kit/examples'),'examples');copy(resolve(root,'deploy/alpha/examples'),'examples/application');
const a=json(resolve(app,'release.json'));
const provenance={format:1,trust:'local-build-not-publisher-signed',source,sdk:{id:m.id,manifestSha256:lock.manifestSha256,archiveSha256:lock.sha256},sourceHashes:a.sourceHashes,patchHashes:a.patchHashes,checks:{foundation:true},resources,limitations:['Native VPS/systemd and long-term capacity not established by this build']};
writeFileSync(resolve(kit,'provenance.json'),JSON.stringify(provenance,null,2)+'\n');
const id='e022-'+createHash('sha256').update(JSON.stringify({source,sdk:lock.manifestSha256,files:a.files})).digest('hex').slice(0,24);
// Older installed managers compare compatibility as a whole. Include the policy
// so they cannot switch to a new budget while retaining their old resource checks.
const compatibility={...a.compatibility,resourcePolicy:sha(resolve(kit,'tools/resources.json'))};
writeFileSync(resolve(kit,'kit.json'),JSON.stringify({format:1,role:'platform',arch:'amd64',debian:'12',version:'0.1.0-alpha.1-test.e022',targetVersion:'0.1.0-alpha.1',releaseId:id,runtime:a.runtime,compatibility,queueSchema:1,alphaBuildId:a.buildId,productionReady:false,trust:'local-build'},null,2)+'\n');
for(const p of inventory(kit))chmodSync(p,p.includes('/bin/')||p.endsWith('.sh')?0o755:0o644);
rmSync(checked);
console.log(JSON.stringify({candidate:kit,releaseId:id,signed:false,next:'Seal as the deployment owner with its local key, then use install.sh'}));
