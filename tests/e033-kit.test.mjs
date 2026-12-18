import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {root} from '../scripts/lib/foundation.mjs';
import {parseJson} from '../tools/monitoring-kit/input.mjs';
import {compare, review} from '../tools/monitoring-kit/review.mjs';
import {createProposal, validateProposal, matchReceipt} from '../tools/monitoring-kit/exchange.mjs';
import {validateBatch, seriesKey, matchBatchReceipt} from '../tools/monitoring-kit/batch.mjs';

const cli = join(root, 'tools/monitoring-kit/cli.mjs');
const examples = join(root, 'docs/integration/examples');
const base = join(examples, 'vite-ai.base.json'), next = join(examples, 'vite-ai.manifest.json');
const plan = 'a'.repeat(64);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const command = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], {encoding:'utf8'}));

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'e033-kit-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  return dir;
}

test('E033: change emits a standalone proposal, preserves UTF-8 bytes and reproduces the offline review', t => {
  const proposal = command('change', 'test', '-', base);
  assert.equal(proposal.base_sha256, null);
  assert.deepEqual(proposal, createProposal('test', '-', base));
  assert.deepEqual(validateProposal(proposal), {
    environment:'test', baseSha256:null, sha256:sha(readFileSync(base)), ...review(base)
  });
  const dir = temp(t), path = join(dir, 'revision.json');
  const crlf = readFileSync(next, 'utf8').replaceAll('\n', '\r\n');
  writeFileSync(path, crlf);
  for (const d of JSON.parse(crlf).definitions) {
    writeFileSync(join(dir, d.sample), readFileSync(join(examples, d.sample)));
  }
  const update = command('change', 'test', base, path);
  assert.equal(update.manifest_json, crlf);
  assert.equal(update.samples.length, 2);
  assert.deepEqual(validateProposal(update), {
    environment:'test', baseSha256:proposal.manifest_sha256, sha256:sha(crlf), ...review(path)
  });
  assert.deepEqual(compare(validateProposal(proposal), validateProposal(update)).added, ['notice_send']);
});

test('E033: change checks project and version history, including semantics and partial retirement', t => {
  const dir = temp(t), path = join(dir, 'revision.json');
  const {manifest} = review(base), d = manifest.definitions[0];
  writeFileSync(join(dir, d.sample), readFileSync(join(examples, d.sample)));
  const update = () => {
    writeFileSync(path, JSON.stringify(manifest));
    return validateProposal(createProposal('test', next, path));
  };
  assert.throws(() => createProposal('test', base, base), /no_change/);
  assert.throws(update, /revision_regression/);
  manifest.revision = '1.1.0';
  assert.throws(update, /revision_conflict/);
  manifest.revision = '1.2.0';
  manifest.project_key = 'other';
  assert.throws(update, /different_project/);
  manifest.project_key = 'vite-ai';
  d.count_unit = 'delivery';
  assert.throws(update, /major_version_required/);
  d.version = '2.0.0';
  const diff = compare(review(next), update());
  assert.deepEqual(diff.changed, ['approval_delivery']);
  assert.deepEqual(diff.removed, ['notice_send']);
  assert.deepEqual(diff.reviewReasons, ['definition_major_changed','retirement_required']);
});

test('E033: reject untrusted report claims, ambiguous JSON, malformed fixtures and invalid bindings', () => {
  const proposal = createProposal('test', base, next);
  const [task, ratio] = proposal.samples;
  for (const invalid of [
    {environment:'../production'}, {environment:'sk-fake'}, {format:2}, {diff:{}}, {activated:true},
    {base_sha256:'a'}, {manifest_sha256:'A'.repeat(64)}, {manifest_json:proposal.manifest_json+' '},
    {samples:[task]}, {samples:[task, ratio, task]}, {samples:[ratio, task]},
    {samples:[{...task, extra:true},ratio]}, {samples:[task, {...ratio, definition_version:'9.9.9'}]},
    {samples:[task, {...ratio, counts:{sent:1, failed:2}}]}, {manifest_json:'\ud800'},
    {manifest_json:' '.repeat(128*1024+1)}, {samples:[' '.repeat(1024*1024)]}
  ]) assert.throws(() => validateProposal({...proposal, ...invalid}));
  const duplicate = proposal.manifest_json.replace('{', String.raw`{"proje\u0063t_key":"other",`);
  assert.throws(() => validateProposal({...proposal, manifest_json:duplicate, manifest_sha256:sha(duplicate)}), /duplicate_key/);
  assert.throws(() => parseJson(Buffer.from(String.raw`{"a":1,"\u0061":2}`)), /duplicate_key/);
  assert.throws(() => parseJson(Buffer.from([0xff])), /invalid_json/);
});

test('E033: match binds scope, both revisions and state without asserting receipt authenticity', t => {
  const proposal = createProposal('test', base, next);
  const pending = {
    format:1, project_key:'vite-ai', environment:'test', base_sha256:proposal.base_sha256,
    manifest_sha256:proposal.manifest_sha256, revision:'1.1.0', state:'pending', plan_revision:null, reason:null
  };
  for (const receipt of [pending, {...pending, state:'rejected', reason:'budget_exceeded'},
    ...['active','superseded'].map(state => ({...pending, state, plan_revision:plan}))]) {
    assert.deepEqual(matchReceipt(proposal, receipt), {
      receipt:'matched', state:receipt.state, reason:receipt.reason, plan_revision:receipt.plan_revision,
      authenticity:'not_checked'
    });
  }
  for (const changes of [
    {format:2}, {project_key:'other'}, {environment:'production'}, {base_sha256:null},
    {manifest_sha256:plan}, {revision:'1.0.0'}, {state:'future'}, {state:'active'}, {state:'superseded'},
    {state:'active', plan_revision:plan.toUpperCase()}, {plan_revision:plan}, {reason:'conflict'},
    {state:'rejected'}, {state:'rejected', reason:'a message'}, {state:'rejected', reason:''}, {grant:true}
  ]) assert.throws(() => matchReceipt(proposal, {...pending, ...changes}));
  const dir = temp(t), change = join(dir, 'change.json'), ack = join(dir, 'receipt.json');
  writeFileSync(change, JSON.stringify(proposal));
  writeFileSync(ack, JSON.stringify({...pending, state:'active', plan_revision:plan}));
  const result = command('match', change, ack);
  assert.deepEqual([result.receipt,result.activated,result.reported,result.offline], ['matched',false,false,true]);
  writeFileSync(ack, JSON.stringify({...pending, state:'rejected', reason:'untrusted data'}));
  const denied = spawnSync(process.execPath, [cli,'match',change,ack], {encoding:'utf8'});
  assert.equal(denied.status, 1);
  assert.equal(denied.stdout, '');
  assert.doesNotMatch(denied.stderr, /untrusted data|receipt\.json/);
});

function fixture() {
  const proposal = createProposal('test', '-', next);
  const {manifest} = validateProposal(proposal);
  const events = manifest.definitions.map((d, i) => ({
    definition_id:d.id, definition_version:d.version, resource_key:d.resource, sample:proposal.samples[i]
  }));
  const batch = {schema_version:2, plan_revision:plan, stream_id:'b'.repeat(32), sequence:1, events};
  return {manifest, batch};
}

test('E033: v2 binds each event to the expected plan, definition, version, resource and sample', () => {
  const {manifest, batch} = fixture();
  const [task, ratio] = batch.events;
  validateBatch(manifest, plan, batch);
  for (const invalid of [
    {schema_version:1}, {environment:'test'}, {stream_id:'B'.repeat(32)}, {sequence:0}, {sequence:1.5},
    {sequence:2**53}, {plan_revision:'c'.repeat(64)}, {events:[]}, {events:Array(33).fill(task)},
    {events:[{...task, scope:'test'}]}, {events:[{...task, definition_id:'other'}]},
    {events:[{...task, definition_version:'1.0.1'}]}, {events:[{...task, resource_key:'other'}]},
    {events:[{...task, sample:ratio.sample}]}, {events:[{...ratio, sample:{...ratio.sample, resource_key:'other'}}]}
  ]) assert.throws(() => validateBatch(manifest, plan, {...batch, ...invalid}));
  assert.throws(() => validateBatch(manifest, 'bogus', {...batch, plan_revision:'bogus'}), /plan_mismatch/);
  assert.throws(() => validateBatch(manifest, plan, {...batch, events:Array(32).fill(ratio)}), /batch_too_large/);
  assert.throws(() => validateBatch(manifest, plan, {...batch, events:[task, task]}), /duplicate_series/);
});

test('E033: repeated dimensions in a different key order do not create a new series', () => {
  const {manifest, batch} = fixture();
  manifest.definitions[1].dimensions = {stage:['prepare','deliver'], mode:['auto']};
  const ratio = batch.events[1];
  ratio.sample.dimensions = {stage:'prepare', mode:'auto'};
  const second = structuredClone(ratio);
  second.sample.dimensions = {mode:'auto', stage:'prepare'};
  batch.events.push(second);
  assert.equal(seriesKey(ratio), seriesKey(second));
  assert.throws(() => validateBatch(manifest, plan, batch), /duplicate_series/);
  second.sample.dimensions.stage = 'deliver';
  validateBatch(manifest, plan, batch);
  second.sample.dimensions.mode = 'other';
  assert.throws(() => validateBatch(manifest, plan, batch), /dimension_mismatch/);
});

test('E033: batch CLI bounds the actual bytes and accepts only exact successful acknowledgements', t => {
  const {batch} = fixture(), dir = temp(t);
  const body = join(dir, 'batch.json'), path = join(dir, 'receipt.json');
  const receipt = {stream_id:batch.stream_id, plan_revision:plan, sequence:1, status:'stored'};
  writeFileSync(body, JSON.stringify(batch));
  assert.equal(command('batch', next, plan, body).receipt, 'not_checked');
  for (const status of ['stored','duplicate']) {
    writeFileSync(path, JSON.stringify({...receipt, status}));
    const result = command('batch', next, plan, body, path);
    assert.deepEqual([result.receipt,result.events,result.wireVersion,result.reported], ['matched',2,2,false]);
  }
  for (const invalid of [
    {sequence:2}, {stream_id:'a'.repeat(32)}, {plan_revision:'d'.repeat(64)}, {status:'queued'}, {extra:true}
  ]) assert.throws(() => matchBatchReceipt(batch, {...receipt, ...invalid}), /receipt_mismatch/);
  writeFileSync(body, JSON.stringify(batch).padEnd(8193));
  const denied = spawnSync(process.execPath, [cli, 'batch', next, plan, body]);
  assert.equal(denied.status, 1);
  assert.equal(JSON.parse(denied.stderr).error, 'file_too_large');
});
