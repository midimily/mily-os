import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {HostQueue} from '../p0/collector/queue.mjs';
import {validateApplication} from '../p0/collector/application-protocol.mjs';
import {HostReceiver} from '../p0/collector/receiver.mjs';
import {IdentityStore} from '../p0/identity/store.mjs';
import {readBusinessMonitoring} from '../p0/identity/monitoring.mjs';
import {productRepository} from '../p0/alpha/overview.mjs';
import {evaluateProduct} from '../p0/alpha/product.mjs';

const scope = {businessId:'vite-ai',environment:'production'};
const other = {...scope,environment:'test'};
const time = 1000000;
const plan = {serviceUnit:'lab.service',healthProfile:'product-v1',taskKey:'approval-notice',
  ttlMs:180000,heartbeatTtlMs:90000,successTtlMs:300000,maxBacklog:10,maxPendingAgeSeconds:900};
const host = {cpu:0.1,memory:0.2,disk:0.3,inode:0.4,uptime:4321};
const pass = {state:'pass',reason:'ok'};
const off = {state:'unknown',reason:'not_configured'};
const passive = {healthProfile:plan.healthProfile,service:{unit:plan.serviceUnit,...pass,restarts:0},
  live:off,ready:off,task:null,taskError:'not_configured'};
const active = {...passive,live:pass,ready:pass};
const task = {schema_version:1,task_key:plan.taskKey,observed_at:time,last_heartbeat_at:time,
  last_success_at:time,backlog:0,oldest_pending_age_seconds:0};

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(),'mily-overview-'));
  const identity = join(dir,'identity.sqlite'), path = join(dir,'receiver.sqlite');
  const store = new IdentityStore(identity);
  const audit = new DatabaseSync(identity);
  store.enroll({subjects:['alice','bob'],businesses:[scope,other].map(s => ({id:s.businessId,environment:s.environment,name:'Lab'})),
    grants:[{subject:'alice',...scope},{subject:'alice',...other},{subject:'bob',...other}]});
  const session = name => store.redeem(store.issue(name,name+':'+Buffer.alloc(32,7).toString('base64'))).token;
  const alice = session('alice'), bob = session('bob');
  let receiver = new HostReceiver(path);
  const key = receiver.provision({id:'lab',...scope,ttlMs:180000});
  const hosts = new HostQueue(join(dir,'hosts.sqlite'));
  const apps = new HostQueue(join(dir,'apps.sqlite'),validateApplication);
  t.after(() => {
    for(const db of [hosts,apps,receiver,audit,store]) db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  function send(queue, values, at, received) {
    const sample = queue.enqueue(values,at);
    const receipt = queue === hosts ? receiver.accept(key,sample,received) : receiver.acceptApplication(key,sample,received);
    assert.equal(receipt.status,'stored');
    queue.acknowledge(receipt);
    assert.equal(queue.status().queued,0);
    return sample;
  }
  return {
    store,alice,bob,receiver,key,
    count:()=>audit.prepare("SELECT count(*) n FROM audit WHERE action='monitoring.business.read'").get().n,
    plan:()=>receiver.configureApplication('lab',plan),
    reboot:()=>{receiver.close();receiver = new HostReceiver(path)},
    host:(values=host,at=time,received=at)=>send(hosts,values,at,received),
    app:(values=passive,at=time,received=at)=>send(apps,values,at,received),
    read:(now=time,requested=scope,user=alice,repo=productRepository(receiver))=>
      readBusinessMonitoring(store,repo,user,requested,()=>now)
  };
}

test('E030-B: both queues persist receipts, passive 6/12 then active 8/12, no synthetic fallback',async t=>{
  const c = setup(t);
  assert.equal((await c.read()).source.applicationState,'not_adapted');
  c.plan();
  const empty = await c.read();
  assert.equal(empty.health,'unknown');
  assert.ok(empty.checks.every(x=>x.reason==='missing' && x.sourceReason===null));
  c.host();
  const sample = c.app();
  assert.equal(c.receiver.acceptApplication(c.key,sample,time+1).status,'duplicate');
  c.reboot();
  const view = await c.read();
  assert.equal(view.health,'unknown');
  assert.equal(view.maintenance,'unknown');
  assert.equal(view.dataMode,'installed_product');
  assert.deepEqual(view.coverage,{fresh:6,applicable:12,failed:0,expired:0});
  assert.deepEqual(Object.values(view.byGroup).map(v=>v.fresh),[5,1,0]);
  assert.equal(view.checks.filter(x=>x.sourceReason==='not_configured').length,6);
  assert.equal(JSON.stringify(view).includes(c.key),false);
  c.app(active,time+1);
  const both = await c.read(time+1);
  assert.equal(both.coverage.fresh,8);
  assert.equal(both.health,'unknown');
  const aged = evaluateProduct(both,time+180000);
  assert.equal(aged.coverage.fresh,3);
  assert.equal(aged.nextExpiry,time+180001);
  const end = await c.read(time+180001);
  assert.deepEqual(end.checks,evaluateProduct(both,time+180001).checks);
  assert.equal(end.coverage.fresh,0);
  assert.equal(end.health,'unknown');
  assert.ok(end.checks.every(x=>x.value===null));
  assert.equal(end.nextExpiry,null);
});

test('E030-B: one audit per grant, no production counts for test, reject inaccessible scope before reading',async t=>{
  const c = setup(t);
  c.plan(); c.host(); c.app();
  const result = await c.read(time,other,c.bob);
  assert.equal(result.source.state,'not_connected');
  assert.equal(result.coverage.fresh,0);
  assert.ok(result.checks.every(x=>!x.evidenceId));
  assert.equal(c.count(),1);
  await assert.rejects(c.read(time,scope,c.bob,{read:()=>assert.fail('unauthorized read')}),/business_not_found/);
  assert.equal(c.count(),1);
  c.receiver.revoke('lab');
  const revoked = await c.read();
  assert.equal(revoked.source.state,'revoked');
  assert.equal(revoked.coverage.fresh,0);
  assert.ok(revoked.checks.every(x=>!x.evidenceId));
});

test('E030-B: refuse mixed installations, environments, clocks, synthetic or missing checks and late revocation',async t=>{
  const c = setup(t);
  c.plan(); c.host(); c.app();
  for (const mutate of [
    r=>{r.scope.environment='test'},r=>{r.source.installationId='other'},r=>{r.evaluatedAt++},
    r=>{r.dataMode='synthetic'},r=>{r.checks.pop()},r=>{r.checks[0].evidenceId=null},
    r=>{c.store.revoke('alice',scope)}
  ]) {
    const repo=productRepository({
      read:(s,n)=>{assert.ok(Object.isFrozen(s));return c.receiver.read(s,n)},
      readApplication:(s,n)=>{const r=c.receiver.readApplication(s,n);mutate(r);return r}
    });
    await assert.rejects(c.read(time,scope,c.alice,repo),/invalid_product|product_installation_mismatch|business_not_found|invalid_session/);
  }
  assert.equal(c.count(),0);
});

test('E030-B: resource pressure, failed readiness, permission gaps and clock skew stay distinct',async t=>{
  const c=setup(t);
  c.plan(); c.host({...host,cpu:0.99});
  c.app({...passive,taskError:'permission'});
  const pressure=await c.read();
  assert.equal(pressure.health,'degraded');
  assert.equal(pressure.checks.filter(x=>x.sourceReason==='permission').length,4);
  c.app({...active,ready:{state:'fail',reason:'http_status'}},time+1);
  const failed=await c.read(time+1);
  assert.equal(failed.health,'unavailable');
  assert.equal(failed.coverage.failed,2);
  c.app(active,time+6000,time+2);
  const skew=await c.read(time+2);
  assert.equal(skew.byGroup.service.fresh,0);
  assert.ok(skew.checks.filter(x=>x.reason==='clock_skew').every(x=>x.value===null));
  assert.equal(skew.checks.filter(x=>x.reason==='clock_skew').length,3);
});

test('E030-B: only 12 valid checks can pass, earliest task expiry and invalid host data remove green',async t=>{
  const c=setup(t);
  c.plan(); c.host(); c.app({...active,task,taskError:'ok'});
  const all=await c.read();
  assert.equal(all.health,'healthy');
  assert.equal(all.coverage.fresh,12);
  assert.equal(all.nextExpiry,time+90000);
  const stale=evaluateProduct(all,time+90000);
  assert.equal(stale.health,'unknown');
  assert.equal(stale.coverage.fresh,11);
  assert.deepEqual(stale.checks,(await c.read(time+90000)).checks);
  c.host({...host,memory:null},time+1);
  assert.equal((await c.read(time+1)).health,'unknown');
});

import {archiveEvidence,readDiagnostics,webPulse} from '../p0/alpha/diagnostics.mjs';
import {guidance,deadlines} from '../p0/alpha/diagnostic-panel.js';

function diagnostic(c,now,requested=scope,user=c.alice) {
  const pulse={report:()=>({status:'unknown'})};
  return readDiagnostics({...c,pulse,rejections:new Map()},user,requested,now);
}
test('E036 separates delayed v1 storage from effective evidence, deduplication and loss of access',t=>{
  const c=setup(t);
  assert.throws(()=>diagnostic(c,time,scope,c.bob),/business_not_found/);
  const first=diagnostic(c,time);
  assert.match(guidance(first.streams[0]),/没有入库/);
  assert.equal(first.streams[1].state,'not_adapted');
  assert.equal(diagnostic(c,time,other).streams[0].state,'not_connected');
  c.plan();
  c.host();
  const late=c.host(host,time-300000,time+200000);
  assert.equal(c.receiver.accept(c.key,late,time+210000).status,'duplicate');
  const report=diagnostic(c,time+210000);
  const stream=report.streams[0];
  assert.deepEqual([stream.rows,stream.lastStoredAt,stream.observedAt,stream.receivedAt],[2,time+200000,time,time]);
  assert.match(guidance(stream),/过期.*后续有入库/);
  assert.equal(report.health,'unknown');
  assert.equal(report.coverage.fresh,0);
  assert(!JSON.stringify(report).includes(c.key));
  c.receiver.revoke('lab');
  const revoked=diagnostic(c,time);
  assert.equal(revoked.streams[0].state,'revoked');
  assert.equal(revoked.streams[0].lastStoredAt,null);
  assert(revoked.streams[0].checks.every(x=>x.evidenceId===null));
});
test('E036 reports both 7/12 gaps, fails at full coverage and expires by the earliest deadline',t=>{
  const c=setup(t);
  c.plan();c.host();c.app({...passive,live:pass});
  const b={id:scope.businessId,environment:scope.environment};
  const partial=diagnostic(c,time);
  assert.equal(partial.coverage.fresh,7);
  assert.match(guidance(partial.streams[1]),/ready 未启用.*任务摘要未接入，4 项未知/);
  assert.throws(()=>deadlines(partial,{...b,environment:'test'}),/invalid_scope/);
  assert.throws(()=>deadlines({...partial,authorizationExpiresAt:time},b),/invalid_scope/);
  assert.throws(()=>deadlines({...partial,extension:{}},b),/invalid_scope/);
  c.app({...active,ready:{state:'fail',reason:'http_status'},task,taskError:'ok'},time+1);
  const full=diagnostic(c,time+1);
  assert.equal(full.coverage.fresh,12);
  assert.equal(full.health,'unavailable');
  assert.match(guidance(full.streams[1]),/ready失败/);
  assert.equal(deadlines(full,b),89999);
  assert.equal(deadlines({...full,authorizationExpiresAt:time+2},b),1);
  assert.equal(deadlines({...full,extension:{authorizationExpiresAt:time+3,series:[]}},
    {...b,resourceMetrics:true}),2);
});
test('E036 page reads do not renew the pulse, and inaccessible archive metadata stays unknown',t=>{
  const pulse=webPulse('package.json');
  t.after(()=>pulse.close());
  const start=pulse.report(Date.now());
  assert(start.committedAt>0);
  assert.equal(pulse.report(start.committedAt+89999).committedAt,start.committedAt);
  assert.equal(pulse.report(start.committedAt+90000).status,'unavailable');
  assert.equal(archiveEvidence(other,'vite-ai-production-a'),null);
  assert.equal(archiveEvidence(scope,'vite-ai-production-a','package.json'),null);
});
