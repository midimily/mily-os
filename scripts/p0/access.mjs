import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve, relative } from 'node:path';
import { readFileSync, writeFileSync, readdirSync, cpSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { root, readJson } from '../lib/foundation.mjs';
import { prepareWorkshop } from './workshop-prepare.mjs';
import { runLab } from './lab-runner.mjs';

const executor = process.argv[2] === '--executor';
const codemode = executor || process.argv[2] === '--codemode';
const logout = codemode || process.argv[2] === '--logout';
const browserSession = process.argv[2] === '--monitor';
const mode = process.argv[logout || browserSession ? 3 : 2] ?? '--docker';
const kind = executor ? 'executor' : codemode ? 'codemode' : browserSession ? 'browser' : logout ? 'logout' : 'access';
const buildKind = browserSession ? 'logout' : kind;
if (process.argv.length > (logout || browserSession ? 4 : 3) || !['--local', '--docker', '--browser'].includes(mode)) throw new Error('Usage: access.mjs [--logout|--monitor|--codemode|--executor] [--local|--docker|--browser]');
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const files = directory => readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
  ? files(resolve(directory, entry.name)) : [resolve(directory, entry.name)]);
const fixture = readJson('.local/p0/revocation-build.json');
const closed = readJson(`.local/p0/${buildKind}-build.json`);
for (const manifest of [fixture, closed]) for (const [path, digest] of Object.entries(manifest.patchHashes)) {
  if (hash(resolve(root, path)) !== digest) throw new Error('Rebuild changed patches first');
}
if (codemode && mode === '--browser') throw new Error('Code Mode is validated through real RPC, not browser UI');
if (executor && mode !== '--docker') throw new Error('Process executor requires the isolated Linux Docker environment');
if (fixture.baseline !== closed.baseline) throw new Error('Fixture baseline mismatch');
const prepared = await prepareWorkshop(`.local/p0/${buildKind}-build.json`);
// The older bundle is test setup only. The closed kernel has no bootstrap switch.
cpSync(resolve(fixture.output, 'bundle'), resolve(prepared.directory, 'fixture-bundle'), { recursive: true });
const backend = createRequire(resolve(root, '.local/p0/upstream/packages/workshop-backend/package.json'));
const frontend = createRequire(resolve(root, '.local/p0/upstream/packages/workshop-frontend/package.json'));
const { build } = await import(pathToFileURL(backend.resolve('esbuild')));
for (const [source, output] of [['identity/server', 'identity-server'], ...(browserSession ? [['browser/server', 'browser-server'], ['identity/bind-workspace', 'bind-workspace']] : []), [`${kind}/${mode === '--browser' ? 'browser' : 'runner'}`, 'check']]) {
  await build({ entryPoints: [resolve(root, `p0/${source}.mjs`)], outfile: resolve(prepared.directory, `${output}.mjs`),
    bundle: true, platform: 'node', format: 'esm', target: 'node24', alias: {
      capnweb: backend.resolve('capnweb'), jose: backend.resolve('jose'),
      'p0-password': resolve(closed.checkout, 'packages/workshop-frontend/src/passwordHash.ts'),
    }, plugins: [{ name: 'local-browser-driver', setup(builder) {
      builder.onResolve({ filter: /^playwright$/ }, () => ({ path: frontend.resolve('playwright'), external: true }));
    } }] });
}
if (browserSession) {
  cpSync(resolve(root, 'p0/browser'), resolve(prepared.directory, 'browser-assets'), { recursive: true, filter: path => !path.endsWith('.mjs') });
}
let config = readFileSync(resolve(prepared.directory, 'workshop.capnp'), 'utf8');
config = config.replace('(name = "ASSETS", service = "assets")', `(name = "ADMINS", text = ${JSON.stringify(JSON.stringify(['alice']))}),(name = "MILY_REVOCATION_KEY", text = embed "revocation-key.txt"),(name = "ASSETS", service = "assets")`);
config = config.replace('sockets = [', 'sockets = [(name = "control",address = "127.0.0.1:0",http = (),service = (name = "workshop",entrypoint = "MilySessionControl")),');
if (codemode) {
  cpSync(resolve(root,'p0/codemode'),resolve(prepared.directory,'codemode'),{recursive:true});
  // Only the model HTTP protocol is replaced. The real kernel, SDK, agent loop and loader execute.
  config = config.replace('globalOutbound = "deny"','globalOutbound = "scripted-model"');
  config = config.replace('services = [', `services = [
    (name = "scripted-model", worker = (
      modules = [(name = "model.js", esModule = embed "codemode/fake-model.js")],
      compatibilityDate = "2026-09-04", globalOutbound = "deny",
      durableObjectNamespaces = [(className = "ScriptedModel", uniqueKey = "mily-p0-model-v1", enableSql = true)],
      durableObjectStorage = (localDisk = "state"),
      bindings = [(name = "MOCK", durableObjectNamespace = (className = "ScriptedModel"))]
    )),`);
  config = config.replace('sockets = [','sockets = [(name = "model",address = "127.0.0.1:0",http = (),service = (name = "scripted-model",entrypoint = "ModelControl")),');
}
if (executor) {
  cpSync(resolve(root,'p0/executor'),resolve(prepared.directory,'executor'),{recursive:true});
  const harness=resolve(closed.output,'executor-harness.js');
  if(hash(harness)!==closed.executionHarnessSha256)throw new Error('Pinned execution harness mismatch');
  cpSync(harness,resolve(prepared.directory,'executor/harness.js'));
  config=config.replace('services = [','services = [(name="executor",external=(address="127.0.0.1:EXECUTOR_PORT",http=())),');
  config=config.replace('(name = "ASSETS", service = "assets")','(name="MILY_CODE_EXECUTOR",service="executor"),(name="MILY_EXECUTOR_KEY",text=embed "executor-key.txt"),(name = "ASSETS", service = "assets")');
}
writeFileSync(resolve(prepared.directory, 'workshop.capnp'), config);
writeFileSync(resolve(prepared.directory, 'fixture.capnp'), config.replaceAll('embed "bundle/', 'embed "fixture-bundle/'));
const sourceHashes = Object.fromEntries(['packages/monitoring-domain/src', 'packages/monitoring-contracts/src', 'p0/access', 'p0/identity', 'p0/upstream', 'p0/upstream-access', ...(logout || browserSession ? ['p0/logout', 'p0/upstream-logout'] : []), ...(browserSession ? ['p0/browser'] : []), ...(codemode ? ['p0/codemode','p0/upstream-codemode'] : []), ...(executor ? ['p0/executor','p0/upstream-executor'] : [])].flatMap(dir => files(resolve(root, dir))).map(path => [relative(root, path), hash(path)]));
const assetHashes = Object.fromEntries(files(resolve(prepared.directory, 'assets')).map(path => [relative(resolve(prepared.directory, 'assets'), path), hash(path)]));
const fixtureBundleHashes = Object.fromEntries(files(resolve(prepared.directory, 'fixture-bundle')).filter(path => !path.endsWith('.map')).map(path => [relative(resolve(prepared.directory, 'fixture-bundle'), path), hash(path)]));
const { directory, ...base } = prepared;
const manifest = { ...base, sourceHashes, assetHashes, fixtureBundleHashes, ...(executor ? {executionHarnessSha256:closed.executionHarnessSha256} : {}) };
writeFileSync(resolve(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
writeFileSync(resolve(root, `.local/p0/${kind}${mode === '--browser' ? '-browser' : ''}.json`), JSON.stringify({ directory, ...manifest }, null, 2) + '\n');
await runLab({ ...prepared, mode: mode === '--browser' ? '--local' : mode, kind: mode === '--browser' ? `${kind}-browser` : kind,
  expectedTests: executor ? 37 : codemode ? 20 : browserSession ? (mode === '--browser' ? 57 : 40) : logout ? (mode === '--browser' ? 21 : 16) : (mode === '--browser' ? 14 : 10) });
