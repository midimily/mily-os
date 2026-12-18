/** E028. Local, single-service compatibility check; never enroll or transmit a sample. */
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {open, readFile, realpath, statfs} from 'node:fs/promises';
import {cpus, totalmem, userInfo} from 'node:os';
import {resolve} from 'node:path';
import {connect} from 'node:tls';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {parseSystemd, probeHealth, readTaskSummary} from '../../p0/collector/application-sample.mjs';

const run = promisify(execFile);
const UNIT = 'viteai-product.service';
const SUMMARY = '/var/lib/viteai-monitor/approval-notice.json';
const HOST = 'mily.midimily.com';
const ROOT = '/opt/viteai-product';
const releases = [
  ['wechat-publishing-fix', 'viteai-wechat-publishing-fix-20261106-1',
    'fd087ac3a38b0ffd2eb05b30bc962fea3587d6286cd45fc1dd7d61ede235951b'],
  ['wechat-execution', 'viteai-wechat-execution-20261105-1',
    'c605654f7cdf28d2ace3d522d80ec8c1870f5cc10feb420d25bf9a00e33fa556'],
];
const reason = e => ['EACCES', 'EPERM'].includes(e.code) ? 'permission'
  : e.code === 'ENOENT' ? 'not_found' : e.killed ? 'timeout' : 'unknown';
const command = async (name, args) => (await run('/usr/bin/' + name, args, {
  encoding:'utf8', timeout:2000, killSignal:'SIGKILL', maxBuffer:16384,
  env:{LANG:'C', PATH:'/usr/bin:/bin', SYSTEMD_PAGER:'cat', SYSTEMD_COLORS:'0'},
})).stdout;

export function options(args) {
  const result = {port:null, task:'unknown', summary:false, egress:false};
  const used = new Set();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (used.has(flag)) throw Error('duplicate');
    used.add(flag);
    if (flag === '--port' && /^[1-9][0-9]{3,4}$/.test(args[i+1])) {
      result.port = Number(args[++i]);
      if (result.port < 1024 || result.port > 65535) throw Error('port');
    } else if (flag === '--task' && ['enabled','disabled'].includes(args[i+1])) {
      result.task = args[++i];
    } else if (flag === '--summary') result.summary = true;
    else if (flag === '--egress') result.egress = true;
    else throw Error('usage');
  }
  return result;
}

// Read only the fixed small release manifest and three source files. Never inspect .env or build secrets.
async function smallFile(path) {
  if (await realpath(path) !== path) throw Error('link');
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await fd.stat();
    if (!info.isFile() || info.size > 256 * 1024) throw Error('invalid');
    const data = Buffer.alloc(info.size + 1);
    if ((await fd.read(data, 0, data.length, 0)).bytesRead !== info.size) throw Error('changed');
    return data.subarray(0, info.size);
  } finally { await fd.close(); }
}
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export async function sourceEvidence(read = smallFile) {
  const matches = [];
  for (const [base, name, expected] of releases) {
    let bytes;
    try { bytes = await read(ROOT + '/' + base + '-manifest.json'); }
    catch (e) {
      if (e.code === 'ENOENT') continue;
      return {state:reason(e)};
    }
    if (sha(bytes) !== expected) return {state:'unrecognized_manifest'};
    const manifest = JSON.parse(bytes);
    if (manifest.package !== name) return {state:'mismatch'};
    try {
      for (const path of ['server/src/product/main.ts', 'server/src/product/app.ts',
        'server/src/product/approval-notice-worker.ts']) {
        if (sha(await read(ROOT + '/' + path)) !== manifest.files[path]) return {state:'source_drift'};
      }
    } catch (e) { return {state:reason(e)}; }
    matches.push(name);
  }
  return matches.length === 1 ? {state:'source_match', candidate:matches[0]}
    : {state:matches.length ? 'ambiguous' : 'not_found'};
}

export async function service(runCommand = command) {
  try {
    const text = await runCommand('systemctl', ['show', '--no-pager',
      '--property=LoadState,ActiveState,SubState,NRestarts,MainPID,InvocationID', '--', UNIT]);
    const lines = text.trim().split('\n');
    const one = key => {
      const list = lines.filter(l => l.startsWith(key + '='));
      return list.length === 1 ? list[0].slice(key.length + 1) : '';
    };
    const state = parseSystemd(lines.filter(l => !/^(MainPID|InvocationID)=/.test(l)).join('\n'), UNIT);
    if (state.state !== 'pass') return {state:state.state === 'fail' ? 'stopped' : state.reason};
    const pid = one('MainPID'), invocation = one('InvocationID');
    if (!/^[1-9]\d{0,8}$/.test(pid) || !/^[a-f0-9]{32}$/.test(invocation)) return {state:'unverified'};
    return {state:'running', pid, invocation};
  } catch (e) { return {state:reason(e)}; }
}

export async function portOwner(port, pid, runCommand = command) {
  try {
    const text = (await runCommand('ss', ['-H', '-ltnp', '( sport = :' + port + ' )'])).trim();
    if (!text) return 'not_listening';
    const lines = text.split('\n');
    if (lines.length !== 1 || lines[0].split(/\s+/)[3] !== '127.0.0.1:' + port)
      return 'not_exclusive_loopback';
    const owners = [...text.matchAll(/\bpid=(\d+),/g)].map(m => m[1]);
    if (!owners.length) return 'owner_unknown';
    return owners.every(value => value === pid) ? 'matched' : 'wrong_process';
  } catch (e) { return reason(e); }
}

export async function product(port, unit = service, owner = portOwner, probe = probeHealth) {
  const before = await unit();
  const out = {unit:UNIT, service:before.state, port, binding:'not_checked',
    live:'not_checked', ready:'not_checked'};
  if (port === null || before.state !== 'running') return out;
  out.binding = await owner(port, before.pid);
  if (out.binding !== 'matched') return out;
  const check = async kind => {
    const r = await probe('http://127.0.0.1:' + port, kind, 'product-v1');
    return r.state === 'pass' ? 'matched' : r.reason;
  };
  const live = await check('live');
  const ready = live === 'matched' ? await check('ready') : 'not_checked';
  const after = await unit();
  if (after.state !== 'running' || after.invocation !== before.invocation || after.pid !== before.pid ||
      await owner(port, before.pid) !== 'matched') return {...out, service:'unstable', binding:'unverified'};
  return {...out, live, ready};
}

export async function reminder(opt, reader = readTaskSummary, clock = Date.now) {
  const out = {declared:opt.task, summary:'not_checked', heartbeat:'unknown',
    success:'unknown', backlog:'unknown', oldest:'unknown'};
  if (!opt.summary) return out;
  const {task, taskError} = await reader(SUMMARY, 'approval-notice');
  if (!task) return {...out, summary:taskError};
  const now = clock();
  const age = (at, ttl) => at == null ? 'unknown' : at > now + 5000 ? 'clock_skew'
    : now - at >= ttl ? 'expired' : 'fresh';
  out.summary = age(task.observed_at, 180000);
  if (out.summary !== 'fresh') return out;
  out.heartbeat = age(task.last_heartbeat_at, 180000);
  out.success = age(task.last_success_at, 3600000);
  out.backlog = task.backlog === null ? 'unknown' : 'present';
  out.oldest = task.oldest_pending_age_seconds === null ? 'unknown' : 'present';
  return out;
}

// Optional, explicitly requested TLS handshake only. No HTTP request, token or sample.
function egress() {
  return new Promise(done => {
    const socket = connect({host:HOST, servername:HOST, port:8447, family:4, rejectUnauthorized:true});
    const timer = setTimeout(() => finish('timeout'), 5000);
    function finish(state) { clearTimeout(timer); socket.destroy(); done(state); }
    socket.once('secureConnect', () => finish(socket.authorized ? 'verified' : 'failed'));
    socket.once('error', () => finish('failed'));
    socket.once('close', () => finish('failed'));
  });
}

async function machine() {
  const debian = await readFile('/etc/os-release','utf8').catch(() => '');
  const fs = await statfs('/').catch(() => null);
  const mem = await readFile('/proc/meminfo','utf8').catch(() => '');
  const available = /^MemAvailable:\s+(\d+) kB$/m.exec(mem);
  return {debian13amd64:process.arch === 'x64' && /^ID=debian$/m.test(debian) &&
    /^VERSION_ID="13"$/m.test(debian), cpuCount:cpus().length, memoryMiB:Math.floor(totalmem()/1048576),
    availableMiB:available ? Math.floor(Number(available[1])/1024) : null,
    freeRootMiB:fs ? Math.floor(fs.bavail*fs.bsize/1048576) : null};
}

export function findings({host, source, application:a, reminder:r, tls}) {
  const gaps = [];
  if (!host.debian13amd64 || !host.cpuCount || !host.memoryMiB || host.availableMiB === null ||
      host.freeRootMiB === null) gaps.push('review_host');
  if (source.state !== 'source_match') gaps.push('confirm_release');
  if (a.service !== 'running') gaps.push('check_product_unit');
  if (!a.port || a.binding !== 'matched') gaps.push('confirm_loopback_port_and_pid');
  else if (a.live !== 'matched' || a.ready !== 'matched') gaps.push('review_product_responses');
  if (r.declared === 'disabled') gaps.push(r.summary === 'fresh' ? 'task_evidence_conflict' : 'select_enabled_task');
  if (r.declared === 'unknown') gaps.push('confirm_worker_enabled');
  if (r.summary !== 'fresh' || r.heartbeat !== 'fresh' || r.success !== 'fresh' ||
      r.backlog !== 'present' || r.oldest !== 'present') gaps.push('verify_task_source');
  if (tls !== 'not_checked' && tls !== 'verified') gaps.push('verify_egress');
  return gaps;
}

async function main() {
  let opt;
  try { opt = options(process.argv.slice(2)); }
  catch {
    console.error('Usage: inspect-a.mjs [--port 1024..65535] [--task enabled|disabled] [--summary] [--egress]');
    process.exitCode = 1;
    return;
  }
  if (process.platform !== 'linux') throw Error('unsupported');
  const asCollector = userInfo().username === 'mily-collector';
  const report = {format:1, diagnostic:'E028', role:'A', product:'vite-ai', intendedEnvironment:'production',
    observedAt:Date.now(), asCollector,
    host:await machine(), source:await sourceEvidence(), runningRelease:'not_verified',
    application:await product(opt.port), reminder:await reminder(opt),
    tls:opt.egress ? await egress() : 'not_checked', productionHealth:'unknown'};
  report.gaps = findings(report);
  report.followUp = ['confirm_running_release'];
  if (!asCollector) report.followUp.push('verify_collector_permissions_separately');
  if (!opt.egress) report.followUp.push('verify_egress');
  console.log(JSON.stringify(report));
  process.exitCode = report.gaps.length ? 2 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => { console.error('E028 A inspection unavailable'); process.exitCode = 1; });
}
