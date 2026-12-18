import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {MetricStore} from '../p0/platform/ingest.mjs';

const example = name => JSON.parse(readFileSync(new URL('../docs/integration/examples/'+name,import.meta.url)));
const now = 1797469200000;
const plan = () => ({
  businessId:'vite-ai',environment:'test',installationId:'local-1',planRevision:'a'.repeat(64),
  manifest:example('vite-ai.manifest.json'),ttlMs:180000
});

function fixture(t,file=':memory:') {
  const db=new DatabaseSync(file);
  t.after(()=>{ if (db.isOpen) db.close(); });
  return {db,store:new MetricStore(db),binding:plan()};
}

function batch(binding,sequence=1) {
  return {schema_version:2,plan_revision:binding.planRevision,stream_id:'1'.repeat(32),sequence,
    events:binding.manifest.definitions.map(d=>({
      definition_id:d.id,definition_version:d.version,resource_key:d.resource,sample:example(d.sample)
    }))};
}

test('empty coverage, partial task and ratio, observed evidence, never inferred business health',t=>{
  const {store,binding}=fixture(t);
  assert.equal(store.read(binding,now).coverage.missing,2);
  const message=batch(binding);
  const ack=store.accept(binding,message,now);
  assert.deepEqual(ack,{plan_revision:binding.planRevision,stream_id:message.stream_id,sequence:1,status:'stored'});
  const snapshot=store.read(binding,now);
  assert.deepEqual(snapshot.scope,{businessId:'vite-ai',environment:'test'});
  assert.deepEqual(snapshot.coverage,{expected:2,fresh:0,partial:2,missing:0,expired:0,noSamples:0,clockSkew:0});
  const [task,ratio]=snapshot.checks;
  assert.equal(task.value.lastSuccessAt,null);
  assert.equal(task.value.backlog,0);
  assert.equal(task.expiresAt,now+165000);
  assert.match(task.evidenceId,/^[a-f0-9]{64}$/);
  assert.notEqual(task.evidenceId,ratio.evidenceId);
  assert.deepEqual(ratio.value,{ratio:17/20,total:20,unknown:1,failed:2,windowStart:now-900000,windowEnd:now});
  assert.equal(ratio.expiresAt,now+2700000);
  assert.equal(snapshot.health,'unknown');
  assert.equal(store.read(binding,now+165000).checks[0].value.lastHeartbeatAt,null);
  assert.equal(store.read(binding,now+180000).coverage.expired,1);
  const late=store.read(binding,now+2700000);
  assert.equal(late.coverage.expired,2);
  assert.ok(late.checks.every(c=>c.value===null));
});

test('refreshing the envelope cannot renew an old window, heartbeat, or success',t=>{
  const {store,binding}=fixture(t);
  const first=batch(binding);
  first.events[0].sample.last_success_at=now;
  first.events[1].sample.counts.unknown=0;
  store.accept(binding,first,now);
  assert.equal(store.read(binding,now).coverage.fresh,2);
  assert.equal(store.read(binding,now).health,'unknown');
  const revised=structuredClone(first);
  revised.sequence=2;
  for (const {sample} of revised.events) sample.observed_at+=2700000;
  revised.events[1].sample.counts.sent++;
  store.accept(binding,revised,now+2700000);
  const [task,ratio]=store.read(binding,now+2700000).checks;
  assert.equal(task.quality,'partial');
  assert.equal(task.value.lastSuccessAt,null);
  assert.equal(task.value.lastHeartbeatAt,null);
  assert.equal(ratio.quality,'expired');
  assert.equal(ratio.value,null);
  assert.equal(ratio.expiresAt,now+2700000);
});

test('zero samples, empty task and unseen dimension combinations are explicitly unknown',t=>{
  const {store,binding}=fixture(t);
  binding.manifest.definitions[1].dimensions={channel:['sms','mail'],stage:['created','accepted']};
  const msg=batch(binding);
  Object.assign(msg.events[0].sample,{last_heartbeat_at:null,backlog:null,oldest_pending_age_seconds:null});
  Object.assign(msg.events[1].sample,{counts:{sent:0,failed:0,unknown:0},dimensions:{stage:'accepted',channel:'mail'}});
  store.accept(binding,msg,now);
  const {checks,coverage,health}=store.read(binding,now);
  assert.equal(coverage.expected,5);
  assert.equal(coverage.missing,4);
  assert.equal(coverage.noSamples,1);
  assert.deepEqual(checks[4].dimensions,{channel:'mail',stage:'accepted'});
  assert.equal(checks[4].quality,'no_samples');
  assert.ok(checks.every(c=>c.value===null));
  assert.equal(health,'unknown');
});

test('scope, installation and plan isolate latest evidence and receipt keys',t=>{
  const {store,binding}=fixture(t);
  store.accept(binding,batch(binding),now);
  const ref=store.read(binding,now).checks[0].evidenceId;
  for (const other of [
    {...binding,environment:'production'},{...binding,installationId:'local-2'},
    {...binding,planRevision:'b'.repeat(64)},
    {...binding,businessId:'other',manifest:{...binding.manifest,project_key:'other'}}
  ]) {
    assert.equal(store.read(other,now).coverage.missing,2);
    assert.equal(store.accept(other,batch(other),now).status,'stored');
    assert.notEqual(store.read(other,now).checks[0].evidenceId,ref);
  }
  for (const invalid of [{businessId:'other'},{ttlMs:0},{environment:''},{planRevision:'x'.repeat(64)}]) {
    assert.throws(()=>store.read({...binding,...invalid},now),/invalid_binding/);
  }
  assert.throws(()=>store.read(binding,null),/invalid_clock/);
  assert.throws(()=>store.accept(binding,batch(binding),NaN),/invalid_clock/);
  assert.throws(()=>store.accept(binding,{...batch(binding),plan_revision:'f'.repeat(64)},now),/plan_mismatch/);
  const wrong=batch(binding,2);
  wrong.events[1].resource_key='other';
  assert.throws(()=>store.accept(binding,wrong,now),/event_binding_mismatch/);
  assert.equal(store.read(binding,now).checks[0].evidenceId,ref);
});

test('same canonical payload after reopen is a durable retry, conflicting payload is refused',t=>{
  const path=mkdtempSync(join(tmpdir(),'e033-receipt-'));
  t.after(()=>rmSync(path,{recursive:true,force:true}));
  const file=join(path,'metrics.sqlite');
  const {db,store,binding}=fixture(t,file);
  const msg=batch(binding);
  store.accept(binding,msg,now);
  const original=store.read(binding,now);
  db.close();
  const second=fixture(t,file).store;
  msg.events[1].sample.counts={unknown:1,failed:2,sent:17};
  assert.equal(second.accept(binding,msg,now+4000000).status,'duplicate');
  assert.deepEqual(second.read(binding,now),original);
  assert.equal(second.read(binding,now+4000000).coverage.expired,2);
  msg.events[1].sample.counts.sent++;
  assert.throws(()=>second.accept(binding,msg,now),/batch_conflict/);
});

test('the last event can roll back the whole batch without committing the caller transaction',t=>{
  const {db,store,binding}=fixture(t);
  db.exec('BEGIN IMMEDIATE');
  store.accept(binding,batch(binding),now);
  const before=store.read(binding,now);
  const conflict=batch(binding,2);
  conflict.events[0].sample.observed_at++;
  conflict.events[1].sample.counts.sent++;
  assert.throws(()=>store.accept(binding,conflict,now+1),/sample_conflict/);
  assert.equal(db.isTransaction,true);
  assert.deepEqual(store.read(binding,now),before);
  conflict.events[1].sample.observed_at++;
  assert.equal(store.accept(binding,conflict,now+1).status,'stored');
  db.exec('ROLLBACK');
  assert.equal(store.read(binding,now).coverage.missing,2);
  assert.equal(store.accept(binding,batch(binding),now).status,'stored');
});

test('late, overlapping and repeated windows cannot replace newer evidence',t=>{
  const {store,binding}=fixture(t);
  const newer=batch(binding);
  newer.events[0].sample.observed_at+=900000;
  const sample=newer.events[1].sample;
  sample.observed_at+=900000;
  sample.window_start+=900000;
  sample.window_end+=900000;
  const at=now+900000;
  store.accept(binding,newer,at);
  const expected=store.read(binding,at);
  store.accept(binding,batch(binding,2),at);
  store.accept(binding,{...newer,sequence:3},at+1);
  assert.deepEqual(store.read(binding,at),expected);
  sample.observed_at++;
  sample.window_start++;
  sample.window_end++;
  assert.throws(()=>store.accept(binding,{...newer,sequence:4},at+1),/overlapping_window/);
  assert.deepEqual(store.read(binding,at),expected);
});

test('future evidence remains invalid and does not block recovery at a trustworthy timestamp',t=>{
  const {store,binding}=fixture(t);
  store.accept(binding,batch(binding),now);
  assert.equal(store.read(binding,now-5001).coverage.clockSkew,2);
  const future=batch(binding,2);
  for (const {sample} of future.events) sample.observed_at+=86400000;
  store.accept(binding,future,now);
  assert.equal(store.read(binding,now).coverage.clockSkew,2);
  assert.equal(store.read(binding,now+86400000).coverage.clockSkew,2);
  store.accept(binding,batch(binding,3),now);
  assert.equal(store.read(binding,now).coverage.clockSkew,2);
  const valid=batch(binding,4);
  valid.events[0].sample.observed_at+=900000;
  const s=valid.events[1].sample;
  s.observed_at+=900000;
  s.window_start+=900000;
  s.window_end+=900000;
  store.accept(binding,valid,now+900000);
  assert.equal(store.read(binding,now+900000).coverage.partial,2);
});

test('bounded receipts retain the sequence fence and limit active streams and series',t=>{
  const {store,db,binding}=fixture(t);
  for (let i=1;i<=65;i++) store.accept(binding,batch(binding,i),now);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM e033_receipts').get().n,64);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM e033_latest').get().n,2);
  assert.throws(()=>store.accept(binding,batch(binding),now),/sequence_too_old/);
  assert.equal(store.accept(binding,batch(binding,2),now).status,'duplicate');
  for (const id of ['2','3','4']) store.accept(binding,{...batch(binding),stream_id:id.repeat(32)},now);
  assert.throws(()=>store.accept(binding,{...batch(binding),stream_id:'5'.repeat(32)},now),/stream_capacity/);
  const labels=Array.from({length:8},(_,i)=>'k'+i);
  const def=binding.manifest.definitions[1];
  def.dimensions={channel:labels,mode:labels};
  for (const id of ['two','three','four']) binding.manifest.definitions.push({...def,id,sample:id+'.sample.json'});
  assert.throws(()=>store.read(binding,now),/series_capacity/);
});

test('carry copies only unchanged definitions and resources without extending TTL or carrying cursors',t=>{
  const {db,store,binding}=fixture(t);
  store.accept(binding,batch(binding),now);
  const before=store.read(binding,now).checks[0];
  const next=structuredClone(binding);
  next.planRevision='b'.repeat(64);
  next.ttlMs=3600000;
  next.manifest.definitions[1].version='1.1.0';
  db.exec('BEGIN IMMEDIATE');
  assert.equal(store.carry(binding,next),1);
  assert.deepEqual(store.read(next,now).checks[0],before);
  assert.equal(store.read(next,now+180000).coverage.expired,1);
  assert.equal(store.read(next,now).coverage.missing,1);
  db.exec('ROLLBACK');
  assert.equal(store.read(next,now).coverage.missing,2);
  assert.equal(store.carry(binding,next),1);
  assert.throws(()=>store.carry(binding,next),/invalid_carry/);
  assert.throws(()=>store.carry(binding,{...next,installationId:'elsewhere'}),/invalid_carry/);
  const first=batch(next);
  first.events.pop();
  assert.equal(store.accept(next,first,now).status,'stored');
  assert.deepEqual(store.read(next,now).checks[0],before);
  const changed=structuredClone(next);
  changed.planRevision='c'.repeat(64);
  changed.manifest.resources[0].feature='other';
  assert.equal(store.carry(next,changed),0);
  const rollback={...binding,planRevision:'d'.repeat(64)};
  assert.equal(store.carry(changed,rollback),0);
  assert.equal(store.read(rollback,now).coverage.missing,2);
});

test('same-window corrections after a plan change preserve the earlier deadline within clock tolerance',t=>{
  const {store,binding}=fixture(t);
  store.accept(binding,batch(binding),now-5000);
  const deadline=now+2700000-5000;
  const next={...binding,planRevision:'b'.repeat(64),ttlMs:3600000};
  assert.equal(store.carry(binding,next),2);
  const correction=batch(next);
  correction.events.shift();
  correction.events[0].sample.observed_at+=60000;
  correction.events[0].sample.counts.sent++;
  store.accept(next,correction,now+60000);
  const check=store.read(next,now+60000).checks[1];
  assert.equal(check.value.total,21);
  assert.equal(check.expiresAt,deadline);
  assert.equal(store.read(next,deadline).checks[1].quality,'expired');
});

test('actual SQLite capacity exhaustion cannot commit partial evidence or a success receipt',t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('PRAGMA page_size=1024');
  const store=new MetricStore(db);
  const binding=plan();
  const d=binding.manifest.definitions[0];
  const msg=batch(binding);
  binding.manifest.definitions=Array.from({length:16},(_,i)=>({...d,id:'d'+i,sample:'d'+i+'.sample.json'}));
  msg.events=binding.manifest.definitions.map(def=>({...msg.events[0],definition_id:def.id}));
  db.exec('PRAGMA max_page_count=1');
  assert.throws(()=>store.accept(binding,msg,now),err=>err.errcode===13); // SQLITE_FULL
  assert.equal(db.isTransaction,false);
  assert.equal(store.read(binding,now).coverage.missing,16);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM e033_receipts').get().n,0);
  db.exec('PRAGMA max_page_count=1024');
  assert.equal(store.accept(binding,msg,now).status,'stored');
  assert.equal(store.read(binding,now).coverage.partial,16);
});
