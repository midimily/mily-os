import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readJson} from '../scripts/lib/foundation.mjs';
import {readTaskSummary} from '../p0/collector/application-sample.mjs';
import {options, sourceEvidence, service, portOwner, product, reminder, findings} from '../deploy/e028/inspect-a.mjs';

const plan = readJson('config/products/vite-ai.plan.json');
const unit = async () => ({state:'running', pid:'123', invocation:'a'.repeat(32)});
const owner = async () => 'matched';
const noProbe = () => assert.fail('must not probe');
const run = text => async () => text;

test('E028 A accepts only single explicit options, with no HTTP, TLS or file probe by default', async () => {
  assert.deepEqual(options([]), {port:null, task:'unknown', summary:false, egress:false});
  assert.equal((await product(null, unit, noProbe, noProbe)).live, 'not_checked');
  assert.equal((await reminder(options([]), noProbe)).summary, 'not_checked');
  for (const args of [['--port','80'], ['--port','65536'], ['--port','1234/'], ['--port','3002','--port','3001'],
    ['--host','example.org'], ['--summary','/tmp/foo'], ['--unit','x.service'], ['--task','yes'], ['--egress','--egress']])
    assert.throws(() => options(args));
});

test('E028 A ignores unrelated releases and does not leak unreadable paths or raw content', async () => {
  const read = async () => Buffer.from('private release data');
  assert.deepEqual(await sourceEvidence(read), {state:'unrecognized_manifest'});
  for (const [code, state] of [['ENOENT','not_found'], ['EPERM','permission']]) {
    assert.deepEqual(await sourceEvidence(async () => { throw Object.assign(Error('sensitive'), {code}); }), {state});
  }
});

test('E028 A pins the unit and owner, refusing foreign, public or ambiguous sockets', async () => {
  const result = await service(async (name, argv) => {
    assert.equal(name, 'systemctl');
    assert.equal(argv[0], 'show');
    assert.equal(argv.at(-1), plan.candidate.application.serviceUnit);
    return 'LoadState=loaded\nActiveState=active\nSubState=running\nNRestarts=2\nMainPID=123\nInvocationID=' + 'a'.repeat(32);
  });
  assert.deepEqual(result, await unit());
  const line = 'LISTEN 0 511 127.0.0.1:3002 0.0.0.0:* users:(("node",pid=123,fd=3))';
  assert.equal(await portOwner(3002,'123',run(line)), 'matched');
  for (const text of [line.replace('pid=123,','pid=1234,'), line.replace('127.0.0.1','0.0.0.0'),
    line.split('users:')[0], line + '\n' + line, '']) {
    const report = await product(3002, unit, (p, pid) => portOwner(p, pid, run(text)), noProbe);
    assert.notEqual(report.binding, 'matched');
    assert.equal(report.ready, 'not_checked');
  }
  const denied = () => service(async () => { throw Object.assign(Error('private'), {code:'EACCES'}); });
  assert.equal((await product(3002, denied, noProbe, noProbe)).service, 'permission');
});

test('E028 A3 verifies the planned origin and both probes independently of release, task and egress gaps', async () => {
  const {baseUrl, serviceUnit, healthProfile} = plan.candidate.application;
  const checks = [];
  const application = await product(3002, unit, owner, async (url, kind, profile) => {
    checks.push([url, kind, profile]);
    return {state:'pass', reason:'ok'};
  });
  assert.deepEqual(checks, [[baseUrl, 'live', healthProfile], [baseUrl, 'ready', healthProfile]]);
  assert.deepEqual(application, {unit:serviceUnit, service:'running', port:3002,
    binding:'matched', live:'matched', ready:'matched'});
  const report = {host:{debian13amd64:true, cpuCount:1, memoryMiB:1024, availableMiB:512, freeRootMiB:5000},
    source:{state:'ambiguous'}, application, reminder:await reminder(options([]), noProbe), tls:'not_checked'};
  const remaining = ['confirm_release', 'confirm_worker_enabled', 'verify_task_source'];
  assert.deepEqual(findings(report), remaining);

  // The separate egress command does not repeat the Product checks.
  const opt = options(['--egress']);
  const egress = {...report, application:await product(opt.port, unit, noProbe, noProbe), tls:'verified'};
  assert.equal(egress.application.live, 'not_checked');
  assert.ok(findings(egress).includes('confirm_loopback_port_and_pid'));
  assert.ok(!findings(egress).includes('verify_egress'));
  for (const tls of ['timeout', 'failed']) {
    assert.ok(findings({...egress, tls}).includes('verify_egress'));
  }
});

test('E028 A discards responses if the service changed while probing', async () => {
  let calls = 0;
  const report = await product(3002, async () => ({...await unit(), pid:String(++calls)}),
    owner, async () => ({state:'pass', reason:'ok'}));
  assert.equal(report.service, 'unstable');
  assert.equal(report.live, 'not_checked');
  assert.equal(report.ready, 'not_checked');
});

test('E028 A summary respects source times, strict fields and disabled-task conflicts', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'e028-')));
  t.after(() => rmSync(dir,{recursive:true, force:true}));
  const path = join(dir,'summary.json');
  const now = 5000000;
  const task = {schema_version:1, task_key:plan.candidate.application.taskKey, observed_at:now,
    last_heartbeat_at:now, last_success_at:null, backlog:0, oldest_pending_age_seconds:0};
  const check = (at, override = {}) => {
    writeFileSync(path, JSON.stringify({...task,...override}));
    return reminder(options(['--task','disabled','--summary']), (_, key) => readTaskSummary(path,key), () => at);
  };
  const report = await check(now);
  assert.equal(report.heartbeat, 'fresh');
  assert.equal(report.success, 'unknown');
  assert.equal((await check(now + plan.candidate.policy.ttlMs)).summary, 'expired');
  assert.equal((await check(now - 6000)).summary, 'clock_skew');
  assert.equal((await check(now, {private:'not-for-report'})).summary, 'invalid');
  const gaps = findings({host:{}, source:{}, application:{}, reminder:report});
  assert.ok(gaps.includes('task_evidence_conflict'));
  assert.ok(gaps.includes('verify_task_source'));
});
