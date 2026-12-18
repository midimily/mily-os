import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {appendFileSync,chmodSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {PlatformRegistry} from '../p0/platform/registry.mjs';
import {SelfCheck,classify,FRESH_FOR} from '../p0/platform/self-check.mjs';
import {inspectEntry,inspectPulse,Observer} from '../p0/platform/observer.mjs';
import {snapshotPlatform,verifySnapshot,restorePlatform} from '../p0/platform/recovery.mjs';
import {createProposal} from '../tools/monitoring-kit/exchange.mjs';

const now=1797400000000;
function temp(t) {
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'mily-local-'));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  return dir;
}
function instance(t) {
  const dir=temp(t),file=join(dir,'platform.sqlite'),db=new PlatformRegistry(file);
  t.after(()=>db.close());
  const k=db.enroll({businessId:'vite-ai',environment:'test',installationId:'isolated',ttlMs:180000,
    maxSeries:8,maxDailyPoints:2000,sources:[
      {resource:'approval-notice',alias:'approval_summary',template:'task.v1',minimumSeconds:60},
      {resource:'approval-notice',alias:'notification_windows',template:'ratio.v1',minimumSeconds:900}
    ]});
  return {dir,file,db,k};
}

test('E033-B check reads cannot refresh heartbeats or reuse a different process heartbeat',t=>{
  const {db,k,file}=instance(t);
  assert.equal(db.selfCheck(k.reader,now).status,'unknown');
  assert.throws(()=>db.selfCheck(k.collector),/role_denied/);
  assert(db.tick(now));
  const before=db.selfCheck(k.reader,now+1);
  assert.equal(before.status,'ready');
  assert.equal(before.businessHealth,'unknown');
  assert.equal(db.selfCheck(k.reader,now-6000).status,'unknown');
  assert.equal(db.selfCheck(k.reader,now+FRESH_FOR-1).sequence,1);
  assert.equal(db.selfCheck(k.reader,now+FRESH_FOR).status,'unavailable');
  const other=new PlatformRegistry(file);
  try {
    assert.equal(other.selfCheck(k.reader,now).status,'unknown');
    other.tick(now+1);
    assert.notEqual(other.selfCheck(k.reader,now+2).bootId,before.bootId);
    assert.equal(db.selfCheck(k.reader,now+3).status,'unavailable');
  } finally {other.close();}
  db.revoke('isolated','reader');
  assert.throws(()=>db.selfCheck(k.reader),/unauthorized/);
});

test('E033-B SQLite commit failure, space pressure and a missing reading never pass',()=>{
  const db=new DatabaseSync(':memory:');
  try {
    const monitor=new SelfCheck(db,':memory:');
    assert(monitor.tick(now));
    db.exec('PRAGMA query_only=ON');
    assert.equal(monitor.tick(now+1),false);
    assert.equal(monitor.report(now+2).status,'unavailable');
    db.exec('PRAGMA query_only=OFF');
    assert(monitor.tick(now+3));
    assert.equal(monitor.report(now+4).status,'unknown');
  } finally {db.close();}
  const result=classify({now,last:{committedAt:now},free:0,pages:91,limit:100,rss:256*1024*1024});
  assert.equal(result.status,'degraded');
  assert.deepEqual(result.reasons,['disk_pressure','database_pressure','process_pressure']);
});

test('E033-B independent observer rejects generic pages, redirects, denied access, stale and ambiguous evidence',t=>{
  const page=readFileSync('p0/alpha/index.html');
  assert.equal(inspectEntry(200,'text/html; charset=UTF-8',page),'page_match');
  assert.equal(inspectEntry(200,'text/html',Buffer.from('<html>ok</html>')),'page_mismatch');
  assert.equal(inspectEntry(302,'text/html',page),'unexpected_http');
  const {k,db}=instance(t);
  db.tick(now);
  const report=db.selfCheck(k.reader,now);
  const probe=(patch={})=>inspectPulse(200,'application/json',Buffer.from(JSON.stringify({...report,...patch})),now);
  assert.equal(probe(),'pulse_fresh');
  assert.equal(probe({committedAt:now-90000}),'pulse_stalled');
  assert.equal(probe({observedAt:now+30000}),'pulse_invalid');
  assert.equal(probe({status:'degraded'}),'pulse_degraded');
  assert.equal(inspectPulse(401,'',Buffer.alloc(0),now),'access_denied');
  assert.equal(inspectPulse(200,'application/json',Buffer.from('{"format":1,"format":1}'),now),'pulse_invalid');
});

test('E033-B observer uses independent durable evidence, deduplicates and requires two consecutive recoveries',t=>{
  const file=join(temp(t),'state.sqlite');
  let obs=new Observer(file,'entry');
  assert.equal(obs.status(now).observer,'not_started');
  assert.equal(obs.record('https_failed',now).reachability,'suspect');
  assert.throws(()=>obs.record('https_failed',now+1),/too_soon/);
  const opened=obs.record('deadline',now+60000);
  assert.equal(opened.event.action,'opened');
  obs.close();
  obs=new Observer(file,'entry');
  try {
    assert.equal(obs.record('page_mismatch',now+120000).event,null);
    assert.equal(obs.record('page_match',now+180000).reachability,'recovering');
    assert.equal(obs.record('observer_error',now+240000).reachability,'unknown');
    assert.equal(obs.record('page_match',now+300000).event,null);
    assert.equal(obs.status(now+390000).observer,'stale');
    assert.equal(obs.status(now+390000).reachability,'unknown');
    assert.equal(obs.record('page_match',now+420000).event,null);
    const recovery=obs.record('page_match',now+480000);
    assert.equal(recovery.event.action,'recovered');
    assert.equal(recovery.event.id,opened.event.id);
    assert.equal(recovery.notification,'not_sent');
    assert.equal(obs.history().length,2);
    assert.throws(()=>obs.record('deadline',now),/clock_regression/);
    assert.throws(()=>obs.record('pulse_fresh',now+540000),/invalid_observation/);
  } finally {obs.close();}
});

test('E033-B transitions stay bounded and gaps, observer faults and access failures do not establish outages',()=>{
  const o=new Observer(':memory:','loopback');
  try {
    o.record('request_failed',now);
    assert.equal(o.record('request_failed',now+100000).event,null);
    assert.equal(o.record('access_denied',now+160000).reachability,'unknown');
    for(let n=0;n<140;n++) o.record(n%4<2?'request_failed':'pulse_fresh',now+220000+n*60000);
    assert.equal(o.history().length,64);
    assert.equal(o.history()[0].kind,'recovered');
  } finally {o.close();}
});

test('E033-B consistent backup, later changes excluded, quarantined restore never resurrects an old token or pending decision',async t=>{
  const {db,k,file,dir}=instance(t);
  const manifest='docs/integration/examples/vite-ai.manifest.json';
  const p=db.propose(k.publisher,createProposal('test','-',manifest));
  const active=db.decide(k.reviewer,p.manifest_sha256,'approve');
  const batch=JSON.parse(readFileSync('docs/integration/wire/batch.json'));
  batch.plan_revision=active.plan_revision;
  db.tick();
  db.accept(k.collector,batch);
  const q=db.propose(k.publisher,createProposal('test',manifest,'docs/integration/examples/vite-ai.changed.json'));
  const saved=await snapshotPlatform(file,dir);
  assert.equal(saved.restore,'not_checked');
  db.accept(k.collector,{...batch,sequence:2});
  db.revoke('isolated','collector');
  const result=await restorePlatform(saved.dir,saved.pin,dir);
  assert.equal(result.service,'not_started');
  const target=join(result.dir,'platform.sqlite');
  assert.equal(readFileSync(target).includes(createHash('sha256').update(k.reader).digest('hex')),false);
  const copy=new DatabaseSync(target,{readOnly:true});
  try {
    assert.equal(copy.prepare('SELECT count(*) n FROM e033_pulse').get().n,0);
    assert.equal(copy.prepare('SELECT count(*) n FROM e033_roles').get().n,0);
    assert.equal(copy.prepare('SELECT count(*) n FROM e033_latest').get().n,2);
    assert.equal(copy.prepare('SELECT max(seq) n FROM e033_receipts').get().n,1);
    assert.equal(copy.prepare('SELECT points FROM e033_usage').get().points,2);
    assert.equal(copy.prepare('SELECT state FROM e033_changes WHERE sha=?').get(q.manifest_sha256).state,'rejected');
  } finally {copy.close();}
  const restored=new PlatformRegistry(target);
  try {
    assert.throws(()=>restored.read(k.reader),/unauthorized/);
    assert.throws(()=>restored.accept(k.collector,batch),/unauthorized/);
  } finally {restored.close();}
  assert.equal(db.status(k.publisher).plan_revision,active.plan_revision);
});

test('E033-B restore verifies external inventory pin, exact content and size before opening a new DB',async t=>{
  const {file,dir}=instance(t);
  const saved=await snapshotPlatform(file,dir);
  await assert.rejects(restorePlatform(saved.dir,'0'.repeat(64),dir),/pin_mismatch/);
  await assert.rejects(restorePlatform(saved.dir,saved.pin,saved.dir),/invalid_destination/);
  const db=join(saved.dir,'platform.sqlite');
  const raw=readFileSync(db);
  raw[raw.length-1]^=1;
  writeFileSync(db,raw);
  await assert.rejects(verifySnapshot(saved.dir,saved.pin),/invalid_snapshot/);
  appendFileSync(join(saved.dir,'inventory.json'),' ');
  await assert.rejects(restorePlatform(saved.dir,saved.pin,dir),/pin_mismatch/);
  writeFileSync(db+'-wal','');
  await assert.rejects(restorePlatform(saved.dir,saved.pin,dir),/unexpected_inventory/);
});

test('E033-B reject symlink, permissive permissions and unknown schema before backup',async t=>{
  const {file,dir}=instance(t);
  const alias=join(dir,'link');
  symlinkSync(file,alias);
  await assert.rejects(snapshotPlatform(alias,dir),/unsafe_path/);
  chmodSync(file,0o644);
  await assert.rejects(snapshotPlatform(file,dir),/unsafe_path/);
  chmodSync(file,0o600);
  const raw=new DatabaseSync(file);
  raw.exec('CREATE TABLE future(x INTEGER)');
  raw.close();
  await assert.rejects(snapshotPlatform(file,dir),/unexpected_schema/);
});
