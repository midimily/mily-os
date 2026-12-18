import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {IdentityStore} from '../p0/identity/store.mjs';
import {HostReceiver} from '../p0/collector/receiver.mjs';
import {readJson} from '../scripts/lib/foundation.mjs';

const args = ['-I', '-B', 'scripts/release/e028/test_b.py'];
const options = {timeout:15000, encoding:'utf8', stdio:['ignore','pipe','pipe']};

test('E028 B reads the existing identity WAL and receiver v2 while both Node stores are live', t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'mily-e028-')));
  const store = new IdentityStore(join(dir, 'identity.sqlite'));
  const receiver = new HostReceiver(join(dir, 'receiver.sqlite'));
  t.after(() => { receiver.close(); store.close(); rmSync(dir,{recursive:true, force:true}); });
  const draft = readJson('config/products/vite-ai.plan.json');
  const {application, policy} = draft.candidate;
  const {serviceUnit, healthProfile, taskKey} = application;
  const scope = {businessId:draft.product.businessId, environment:draft.target.environment};
  store.enroll({subjects:['fixture'], businesses:[{id:scope.businessId, name:'synthetic', environment:scope.environment}],
    grants:[{subject:'fixture', ...scope}]});
  const id = 'fixture-installation';
  const secret = receiver.provision({id, ...scope, ttlMs:draft.candidate.host.ttlMs});
  receiver.configureApplication(id, {serviceUnit, healthProfile, taskKey, ...policy});
  const sample = {schema_version:1, stream_id:'f'.repeat(32), sequence:1, observed_at:100000,
    values:{cpu:0.1, memory:0.2, disk:0.1, inode:0.1, uptime:321}};
  receiver.accept(secret, sample, 100000);
  const inspect = () => {
    const text = execFileSync('python3', [...args, dir], options);
    assert.ok(!text.includes('fixture') && !text.includes(secret) && !text.includes('uptime'));
    return JSON.parse(text);
  };
  const report = inspect();
  assert.equal(report.scope.state, 'grant_present');
  assert.equal(report.receiver.state, 'matched');
  assert.equal(report.receiver.capacity.hostRowsRemaining, 4999);
  assert.equal(receiver.accept(secret, sample).status, 'duplicate');
  store.revoke('fixture', scope);
  receiver.revoke(id);
  const revoked = inspect();
  assert.equal(revoked.scope.state, 'revocation_pending');
  assert.equal(revoked.receiver.state, 'revoked_slot_occupied');
});

test('E028 B read-only, no-grant, conflict, capacity and runtime checks', () => {
  execFileSync('python3', args, options);
});
