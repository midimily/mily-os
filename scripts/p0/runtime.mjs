import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { homedir } from 'node:os';
import { root, readJson } from '../lib/foundation.mjs';
import { buildEnvironment, runRecorded } from './process.mjs';

const mode = process.argv[2] || '--docker';
if (process.argv.length > 3 || !['--docker','--local'].includes(mode)) throw new Error('Usage: pnpm p0:runtime [--docker|--local]');
const directory = resolve(root, '.local/p0/evidence', `runtime-${mode.slice(2)}-${Date.now()}`);
mkdirSync(directory, {recursive: true});
const env = buildEnvironment(process.env.PATH);
const report = {kind: 'runtime-driver', baseline: readJson('config/upstream-baseline.json').commit, mode, steps: [], passed: false};
const record = async (name, command, args, extraEnv = {}) => {
  console.log(`P0 ${name}: ${directory}/${name}.log`);
  const result = await runRecorded({command,args,cwd:root,env:{...env,...extraEnv},log:resolve(directory,`${name}.log`),timeoutMs:name === 'probes' ? 120000 : 900000});
  report.steps.push({name,...result});
  if (!result.passed) throw new Error(`${name} failed; inspect ${name}.log`);
};
const dockerArgs = ['--config',resolve(root,'.local/p0/docker'),'--host',`unix://${homedir()}/.colima/mily-os-p0/docker.sock`];
const docker = args => execFileSync('docker', [...dockerArgs,...args], {env,encoding:'utf8',timeout:30000});
const container = `mily-p0-${Date.now()}`;
let containerAttempted = false;
try {
  if (mode === '--local') {
    await record('probes', process.execPath, ['p0/runtime/run.mjs'], {
      P0_WORKERD: resolve(root,'.local/p0/toolchain/node_modules/workerd/bin/workerd'),
      P0_OUTPUT: resolve(directory,'data'),
    });
  } else {
    report.docker = JSON.parse(docker(['version','--format','{{json .Server}}']));
    if (report.docker.Os !== 'linux') throw new Error('P0 Docker server must be Linux');
    await record('image-build','docker',[...dockerArgs,'build','--tag','mily-p0-runtime:local',resolve(root,'p0/runtime')]);
    const image = JSON.parse(docker(['image','inspect','mily-p0-runtime:local']))[0];
    report.image = {id:image.Id,arch:image.Architecture,os:image.Os};
    report.isolation = {network:'none',readOnly:true,user:'1000:1000',cpus:2,memory:'1g',pids:128,capabilities:'none'};
    containerAttempted = true;
    await record('probes','docker',[...dockerArgs,'run','--name',container,
      '--network','none','--read-only','--user','1000:1000','--cap-drop','ALL',
      '--security-opt','no-new-privileges','--cpus','2','--memory','1g','--pids-limit','128',
      '--tmpfs','/tmp:rw,nosuid,nodev,size=256m',image.Id]);
  }
  report.probes = JSON.parse(readFileSync(resolve(directory,'probes.log'),'utf8'));
  if (report.probes.passed !== true || report.probes.tests.length !== 5) throw new Error('Incomplete probe report');
  report.passed = true;
} catch (error) { report.error = error.message; process.exitCode = 1; }
finally {
  if (containerAttempted) {
    try { docker(['rm','--force',container]); report.containerRemoved = true; }
    catch (error) { report.cleanupError = error.message; report.passed = false; process.exitCode = 1; }
  }
  writeFileSync(resolve(directory,'result.json'),JSON.stringify(report,null,2)+'\n');
  console.log(`P0 runtime: ${report.passed ? 'PASS' : 'FAIL'}; ${directory}/result.json`);
}
