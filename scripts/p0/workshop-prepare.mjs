import { mkdirSync, mkdtempSync, cpSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { root, readJson } from '../lib/foundation.mjs';

export async function prepareWorkshop(buildPath = '.local/p0/workshop-build.json') {
const checkout = resolve(root,'.local/p0/upstream');
const build = readJson(buildPath);
const baseline = readJson('config/upstream-baseline.json').commit;
if (build.baseline !== baseline || execFileSync('git',['-C',checkout,'rev-parse','HEAD'],{encoding:'utf8'}).trim() !== baseline || execFileSync('git',['-C',checkout,'status','--porcelain'],{encoding:'utf8'}).trim()) throw new Error('Pinned upstream checkout mismatch');
// Exclusive allocation precedes every copy: same-millisecond parallel runs must never share evidence or bundles.
const directory = mkdtempSync(resolve(root,'.local/p0',`workshop-${Date.now()}-`));
cpSync(resolve(build.output,'bundle'),resolve(directory,'bundle'),{recursive:true});
cpSync(resolve(checkout,'LICENSE'),resolve(directory,'UPSTREAM-LICENSE'));
cpSync(build.assets ?? resolve(checkout,'packages/workshop-frontend/dist'),resolve(directory,'assets'),{recursive:true});
cpSync(resolve(root,'p0/storage'),resolve(directory,'storage'),{recursive:true});
cpSync(resolve(root,'p0/workshop/storage-check.js'),resolve(directory,'storage-check.js'));
mkdirSync(resolve(directory,'state'));
const quoted = value => JSON.stringify(value);
const wrapped = (name,scope,kind) => `(name = ${quoted(name)}, wrapped = (moduleName = "mily:storage", entrypoint = ${quoted(kind)}, innerBindings = [(name = "STORE", durableObjectNamespace = (className = "Store", serviceName = "storage")), (name = "SCOPE", text = ${quoted(scope)})]))`;
const modules = readdirSync(resolve(directory,'bundle')).filter(name=>/\.(js|txt|wasm)$/.test(name)).sort((a,b)=> a === 'server.js' ? -1 : b === 'server.js' ? 1 : a.localeCompare(b)).map(name=>`(name = ${quoted(name)}, ${name.endsWith('.js') ? 'esModule' : name.endsWith('.txt') ? 'text' : 'wasm'} = embed ${quoted('bundle/'+name)})`);
const classes = ['UserDurableObject','OverseerDurableObject','AdminSettings','PendingLogin','UserDirectoryDurableObject','AdminAuditDurableObject'];
const config = `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
 extensions = [(modules = [
   (name = "mily:storage", internal = true, esModule = embed "storage/bindings.js"),
   (name = "mily:storage-core", internal = true, esModule = embed "storage/core.js")
 ])],
 services = [
  (name = "workshop", worker = (
   modules = [${modules.join(',')}],
   compatibilityDate = "2026-09-04", compatibilityFlags = ["nodejs_compat","allow_irrevocable_stub_storage","global_fetch_strictly_public"],
   durableObjectNamespaces = [${classes.map(name=>`(className = ${quoted(name)}, uniqueKey = ${quoted('mily-p0-'+name+'-v1')}, enableSql = true)`).join(',')}],
   durableObjectStorage = (localDisk = "state"), globalOutbound = "deny",
   bindings = [${wrapped('BLUEPRINTS','blueprints','kv')},${wrapped('AVATARS','avatars','kv')},${wrapped('BLUEPRINT_CONTENT','blueprint-content','r2')},
    (name = "LOADER", workerLoader = (id = "mily-p0-workshop-loader")),
    (name = "WORKSHOP_ENVIRONMENT", text = "test"),
    (name = "CF_VERSION_METADATA", json = "{\\"id\\":\\"mily-p0-${baseline.slice(0,12)}\\",\\"tag\\":\\"isolated-p0\\"}"),
    (name = "ASSETS", service = "assets")]
  )),
  (name = "storage", worker = (
   modules = [(name = "store.js", esModule = embed "storage/store.js"),(name = "core.js", esModule = embed "storage/core.js")],
   compatibilityDate = "2026-09-04", globalOutbound = "deny",
   durableObjectNamespaces = [(className = "Store",uniqueKey = "mily-p0-binding-store-v1",enableSql = true)],
   durableObjectStorage = (localDisk = "state")
  )),
  (name = "storage-check", worker = (
   modules = [(name = "check.js",esModule = embed "storage-check.js")],compatibilityDate = "2026-09-04",globalOutbound = "deny",
   bindings = [${wrapped('KV','contract-a','kv')},${wrapped('OTHER','contract-b','kv')},${wrapped('R2','contract-r2','r2')},(name = "RAW",durableObjectNamespace = (className = "Store",serviceName = "storage"))]
  )),
  (name = "state",disk = (path = "state",writable = true)),
  (name = "assets",assets = (path = "assets",config = "{\\"not_found_handling\\":\\"single-page-application\\"}",compatibilityDate = "2026-09-04")),
  (name = "deny",network = (allow = []))
 ],
 sockets = [(name = "http",address = "127.0.0.1:8788",http = (),service = "workshop"),(name = "contracts",address = "127.0.0.1:8789",http = (),service = "storage-check")]
);
`;
writeFileSync(resolve(directory,'workshop.capnp'),config);
const require = createRequire(resolve(checkout,'packages/workshop-backend/package.json'));
const {build: bundle} = await import(pathToFileURL(require.resolve('esbuild')));
await bundle({entryPoints:[resolve(root,'p0/workshop/check.mjs')],bundle:true,platform:'node',format:'esm',target:'node24',outfile:resolve(directory,'check.mjs'),alias:{capnweb:require.resolve('capnweb')}});
const files = readdirSync(resolve(directory,'bundle')).filter(name=>!name.endsWith('.map'));
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const expectedBlueprints = readdirSync(resolve(checkout,'packages/bundled-blueprints/blueprints')).map(name=>JSON.parse(readFileSync(resolve(checkout,'packages/bundled-blueprints/blueprints',name,'blueprint.json'))).blueprintId).sort();
const manifest = {baseline,expectedBlueprints,...(build.patchHashes ? {patchHashes:build.patchHashes} : {}),bundleHashes:Object.fromEntries(files.map(name=>[name,hash(resolve(directory,'bundle',name))]))};
writeFileSync(resolve(directory,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
writeFileSync(resolve(root,'.local/p0/workshop.json'),JSON.stringify({directory,...manifest},null,2)+'\n');
console.log(`Prepared isolated Workshop: ${directory}`);
return {directory,...manifest};
}
