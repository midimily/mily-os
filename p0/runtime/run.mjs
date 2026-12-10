import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, cp, readFile, writeFile } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { platform, arch, release } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';

const source = dirname(fileURLToPath(import.meta.url));
const binary = process.env.P0_WORKERD || resolve(source, 'node_modules/workerd/bin/workerd');
const directory = process.env.P0_OUTPUT || resolve(source, '../../.local/p0/evidence', `runtime-${Date.now()}`);
await mkdir(directory, {recursive: true});
const primary = resolve(directory, 'primary');
const restored = resolve(directory, 'restored');
await mkdir(resolve(primary, 'state'), {recursive: true});
for (const name of ['probe.capnp', 'probe.js']) await cp(resolve(source, name), resolve(primary, name));
const token = randomUUID();
await writeFile(resolve(primary, 'probe.js'), (await readFile(resolve(primary, 'probe.js'), 'utf8')).replace('__P0_RUN_TOKEN__', token));
const report = {
  kind: 'runtime-primitives', environment: {platform: platform(), arch: arch(), release: release(), node: process.version},
  workerd: execFileSync(binary, ['--version'], {encoding: 'utf8'}).trim(),
  sourceHashes: Object.fromEntries(await Promise.all(['probe.capnp','probe.js','run.mjs'].map(async name => [name, createHash('sha256').update(await readFile(resolve(source, name))).digest('hex')]))),
  startedAt: new Date().toISOString(), tests: [], passed: false,
  limitations: ['Synthetic fixture, not upstream Workspace/Code Mode', 'No external effect exactly-once proof', 'No per-isolate CPU/memory or rollback-schema validation'],
};
let child;
let runtimeLog = '';
let interruption;
const interrupt = signal => {
  interruption = new Error(`Probe interrupted by ${signal}`);
  if (child?.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
};
const onTerm = () => interrupt('SIGTERM');
const onInt = () => interrupt('SIGINT');
process.on('SIGTERM', onTerm);
process.on('SIGINT', onInt);
const request = async (path, method = 'GET') => {
  if (interruption) throw interruption;
  const response = await fetch(`http://127.0.0.1:8787${path}`, {method, headers: {'X-P0-Run': token}, signal: AbortSignal.timeout(2000)});
  assert.equal(response.status, 200, `${path}: ${await response.clone().text()}`);
  return response.json();
};
const start = async cwd => {
  if (interruption) throw interruption;
  child = spawn(binary, ['serve', '--experimental', 'probe.capnp'], {cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe']});
  child.on('error', error => { runtimeLog += `${error.message}\n`; });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { runtimeLog += data.toString(); });
  for (let i = 0; i < 100; i++) {
    if (interruption) throw interruption;
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`workerd exited: ${runtimeLog}`);
    try { await request('/ping'); return; } catch { await delay(100); }
  }
  throw new Error(`workerd startup timed out: ${runtimeLog}`);
};
const stop = async signal => {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const ended = once(child, 'close');
  const kill = value => { try { process.kill(-child.pid, value); } catch {} };
  kill(signal);
  const force = setTimeout(() => kill('SIGKILL'), 3000);
  try { await ended; } finally { clearTimeout(force); }
};
const test = async (name, fn) => {
  const at = Date.now();
  try { await fn(); if (interruption) throw interruption; report.tests.push({name, status: 'passed', durationMs: Date.now() - at}); }
  catch (error) { report.tests.push({name, status: 'failed', error: error.message}); throw error; }
};
const expected = {value: 'committed', rows: [{id: 1, value: 'committed'}], facetCount: 1, alarms: 0};
try {
  await test('standalone-start', () => start(primary));
  await test('kv-sql-rollback-and-persistent-facet', async () => {
    assert.deepEqual(await request('/seed', 'POST'), {rolledBack: true, ...expected});
  });
  await test('dynamic-worker-binding-and-egress-denial', async () => {
    const result = await request('/dynamic');
    report.dynamic = result;
    assert.equal(result.answer, 42);
    assert.deepEqual(result.bindings, []);
    assert.equal(result.attempts.length, 3);
    assert.ok(result.attempts.every(attempt => attempt.denied));
    for (const attempt of result.attempts) assert.match(attempt.reason, /not permitted to access the internet/);
  });
  await test('sigkill-restart-state-and-alarm', async () => {
    await request('/schedule', 'POST');
    await stop('SIGKILL');
    await start(primary);
    let result;
    for (let i = 0; i < 80; i++) {
      result = await request('/read');
      if (result.alarms > 0) break;
      await delay(100);
    }
    assert.deepEqual(result, {...expected, alarms: 1});
  });
  await test('stopped-full-directory-restore', async () => {
    await stop('SIGTERM');
    await cp(primary, restored, {recursive: true, errorOnExist: true, force: false});
    await start(restored);
    assert.deepEqual(await request('/read'), {...expected, alarms: 1});
  });
  report.passed = true;
} catch (error) { report.error = error.message; process.exitCode = 1; }
finally {
  await stop('SIGTERM');
  if (interruption) { report.passed = false; report.error = interruption.message; process.exitCode = 1; }
  report.endedAt = new Date().toISOString();
  await writeFile(resolve(directory, 'workerd.log'), runtimeLog);
  if (!report.passed) report.runtimeLog = runtimeLog;
  await writeFile(resolve(directory, 'result.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
  process.off('SIGTERM', onTerm);
  process.off('SIGINT', onInt);
}
