import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, writeFileSync, symlinkSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve, join} from 'node:path';
import {Ajv2020} from 'ajv/dist/2020.js';
import {root} from '../scripts/lib/foundation.mjs';
import {readJson} from '../tools/monitoring-kit/input.mjs';
import {validateManifest,validateSample} from '../tools/monitoring-kit/contract.mjs';
import {review,compare} from '../tools/monitoring-kit/review.mjs';
import {validateTask} from '../p0/collector/application-protocol.mjs';
import {HostReceiver} from '../p0/collector/receiver.mjs';
import {productRepository} from '../p0/alpha/overview.mjs';
import {IdentityStore} from '../p0/identity/store.mjs';
import {readBusinessMonitoring} from '../p0/identity/monitoring.mjs';

const kit = resolve(root,'tools/monitoring-kit');
const file = path => resolve(root,'docs/integration',path+'.json');
const example = name => file('examples/'+name);
const wire = name => file('wire/'+name);
const json = file => JSON.parse(readFileSync(file,'utf8'));
const base = example('vite-ai.base'), next = example('vite-ai.manifest');
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(),'e032-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  return dir;
}
function cmd(...args) {
  return JSON.parse(execFileSync(process.execPath,[join(kit,'cli.mjs'),...args],{encoding:'utf8'}));
}

test('E032: project examples satisfy the three schemas, runtime references and v1 task adapter',()=>{
  const ajv = new Ajv2020({strict:true});
  const schema = name => ajv.compile(json(join(kit,'schema',name+'.v1.json')));
  for (const [name,path] of [['manifest',next],['task',example('approval-notice.sample')],['ratio',example('notice-send.sample')]]) {
    const validate=schema(name), sample=json(path);
    assert.equal(validate(sample),true,JSON.stringify(validate.errors));
    assert.equal(validate({...sample,token:'forbidden'}),false);
  }
  const value = json(example('approval-notice.sample'));
  assert.deepEqual(validateTask(value),value);
  assert.deepEqual(json(wire('application')).values.task,value);
  const check = cmd('check',next);
  assert.deepEqual([check.valid,check.offline,check.activated,check.reported],[true,true,false,false]);
  assert.equal(check.definitions[0].unknownFields,1);
  assert.equal(check.definitions[1].sampleRatio,0.85);
  assert.equal(check.dailyPoints,1536);
  assert.equal(check.series,2);
});

test('E032: unknown fields, unsafe sample paths, duplicate IDs, invalid references and unbounded labels fail',()=>{
  for (const mutate of [
    m=>m.url='https://example.invalid',
    m=>m.definitions[0].sample='../outside.sample.json',
    m=>m.definitions[0].sample='/tmp/test.sample.json',
    m=>m.definitions[0].source_alias='constructor',
    m=>m.definitions[0].resource='unregistered',
    m=>m.definitions.push({...m.definitions[0]}),
    m=>m.resources.push({...m.resources[0]}),
    m=>m.definitions[1].denominator=['sent','failed','failed'],
    m=>m.definitions[1].dimensions={user_id:['a']},
    m=>m.definitions[1].dimensions=Object.fromEntries(['operation','mode','channel'].map(k=>[k,['a','b','c','d','e']])),
    m=>m.definitions[0].interval_seconds=0,
    m=>m.definitions[0].data_class='raw'
  ]) {
    const m=json(next); mutate(m);
    assert.throws(()=>validateManifest(m));
  }
});

test('E032: task must match resource, success and heartbeat clocks and queue semantics',()=>{
  const [d]=json(next).definitions, sample=json(wire('application')).values.task;
  for (const invalid of [
    {task_key:'other'}, {last_heartbeat_at:sample.observed_at+6000},
    {last_success_at:-1}, {oldest_pending_age_seconds:2},
    {backlog:null}, {backlog:-1}, {extra:true}
  ]) assert.throws(()=>validateSample(d,{...sample,...invalid}));
  validateSample(d,{...sample,backlog:null,oldest_pending_age_seconds:null});
});

test('E032: denominator, dimensions, version and window are bound to one definition, idle is not success',t=>{
  const dir=temp(t), m=json(next), d=m.definitions[1], ratio=json(example('notice-send.sample'));
  for (const invalid of [
    {counts:{sent:2,failed:1}}, {counts:{sent:Number.MAX_SAFE_INTEGER,failed:1,unknown:0}},
    {counts:{sent:1,failed:0,unknown:-1}}, {counts:{accepted:1,failed:0,unknown:1}},
    {window_end:ratio.window_end-1}, {observed_at:ratio.window_end-1},
    {dimensions:{stage:'new'}}, {definition_version:'1.0.1'}, {resource_key:'wrong'}, {definition_id:'wrong'}
  ]) assert.throws(()=>validateSample(d,{...ratio,...invalid}));
  d.dimensions={stage:['prepare','deliver']};
  m.definitions=[d];
  validateManifest(m);
  assert.throws(()=>validateSample(d,{...ratio,dimensions:{stage:'unapproved'}}));
  writeFileSync(join(dir,'manifest.json'),JSON.stringify(m));
  writeFileSync(join(dir,d.sample),JSON.stringify({...ratio,dimensions:{stage:'deliver'},counts:{sent:0,failed:0,unknown:0}}));
  const r=review(join(dir,'manifest.json')).report;
  assert.equal(r.dailyPoints,192);
  assert.equal(r.definitions[0].sampleQuality,'no_samples');
  assert.equal(r.definitions[0].sampleRatio,null);
});

test('E032: file guard rejects links, oversized, invalid UTF-8, deeply nested and escaped duplicate keys without leaking inputs',t=>{
  const dir=temp(t), path=join(dir,'m.json');
  for (const data of [Buffer.from([0xff]),'x'.repeat(4097),'['.repeat(30)+'0'+']'.repeat(30),
    String.raw`{"a":{"x":2,"\u0078":3}}`]) {
    writeFileSync(path,data);
    assert.throws(()=>readJson(path));
  }
  writeFileSync(path,'{"a":[{"x":1},{"x":2}]}');
  assert.equal(readJson(path).value.a[1].x,2);
  writeFileSync(path,JSON.stringify({...json(base),secret:'secret-canary'}));
  const response=spawnSync(process.execPath,[join(kit,'cli.mjs'),'check',path],{encoding:'utf8'});
  assert.equal(response.status,1);
  assert.doesNotMatch(response.stderr+response.stdout,/secret-canary|m\.json/);
  const m=json(base);
  writeFileSync(path,JSON.stringify(m));
  symlinkSync(example('approval-notice.sample'),join(dir,m.definitions[0].sample));
  assert.throws(()=>review(path),/invalid_file/);
});

test('E032: revision diff is per project, never authorizes rollout or silently redefines semantics',()=>{
  const result=cmd('diff',base,next);
  assert.deepEqual(result.diff.added,['notice_send']);
  assert.equal(result.diff.dailyPointsDelta,96);
  assert.deepEqual(result.diff.reviewReasons,['check_grants_and_quota']);
  assert.equal(result.activated,false);
  const original=review(base), newer=review(next);
  assert.throws(()=>compare(newer,original),/regression/);
  assert.throws(()=>compare(original,{...original,report:{...original.report,sha256:'changed'}}),/conflict/);
  const altered=structuredClone(newer);
  altered.manifest.project_key='other';
  assert.throws(()=>compare(original,altered),/different_project/);
  newer.manifest.definitions[0].count_unit='delivery';
  assert.throws(()=>compare(original,newer),/major_version_required/);
  newer.manifest.definitions[0].version='2.0.0';
  assert.ok(compare(original,newer).reviewReasons.includes('definition_major_changed'));
  const replacement=review(base);
  replacement.manifest.revision='1.2.0';
  const removed=compare(review(next),replacement);
  assert.deepEqual(removed.removed,['notice_send']);
  assert.ok(removed.reviewReasons.includes('retirement_required'));
});

test('E032: wire checks use the receiver validators and receipts are bound to their own stream and sequence',t=>{
  for (const stream of ['host','application']) {
    const result=cmd('wire',stream,wire(stream),wire(stream+'.receipt'));
    assert.equal(result.receipt,'matched');
    assert.equal(result.reported,false);
  }
  const path=join(temp(t),'receipt.json');
  const ack=json(wire('application.receipt'));
  writeFileSync(path,JSON.stringify({...ack,status:'duplicate'}));
  assert.equal(cmd('wire','application',wire('application'),path).receipt,'matched');
  for (const diff of [{sequence:2},{status:'queued'},{stream_id:'1'.repeat(32)},{extra:true}]) {
    writeFileSync(path,JSON.stringify({...ack,...diff}));
    const bad=spawnSync(process.execPath,[join(kit,'cli.mjs'),'wire','application',wire('application'),path]);
    assert.equal(bad.status,1);
    assert.equal(JSON.parse(bad.stderr).error,'receipt_mismatch');
  }
  for (const body of [next,example('approval-notice.sample'),example('notice-send.sample'),wire('host')]) {
    assert.equal(spawnSync(process.execPath,[join(kit,'cli.mjs'),'wire','application',body]).status,1);
  }
});

test('E032: isolated v1 receiver accepts both wire fixtures, rejects cross-scope writes and preserves expiry on replay',async t=>{
  const dir=temp(t);
  const store=new IdentityStore(join(dir,'identity.sqlite')), receiver=new HostReceiver(join(dir,'receiver.sqlite'));
  t.after(()=>{store.close();receiver.close()});
  const scope={businessId:'vite-ai',environment:'test'};
  const production={...scope,environment:'production'};
  store.enroll({subjects:['viewer'],businesses:[scope,production].map(({businessId,environment})=>({id:businessId,environment,name:'Synthetic'})),grants:[{subject:'viewer',...scope}]});
  const session=store.redeem(store.issue('viewer','viewer:'+Buffer.alloc(32,5).toString('base64'))).token;
  const key=receiver.provision({id:'local-source',...scope,ttlMs:180000});
  receiver.configureApplication('local-source',{serviceUnit:'viteai-product.service',healthProfile:'product-v1',
    taskKey:'approval-notice',ttlMs:180000,heartbeatTtlMs:180000,successTtlMs:3600000,maxBacklog:10,maxPendingAgeSeconds:600});
  const host=json(wire('host')), app=json(wire('application')), now=app.observed_at;
  const read=(s,time)=>readBusinessMonitoring(store,productRepository(receiver),session,s,()=>time);
  assert.throws(()=>receiver.accept(key,{...host,environment:'production'},now));
  assert.throws(()=>receiver.acceptApplication(key,{...app,values:{...app.values,task:{...app.values.task,task_key:'other'}}},now));
  assert.deepEqual(receiver.accept(key,host,now),json(wire('host.receipt')));
  assert.deepEqual(receiver.acceptApplication(key,app,now),json(wire('application.receipt')));
  assert.equal(receiver.acceptApplication(key,app,now+90000).status,'duplicate');
  assert.throws(()=>receiver.acceptApplication(key,{...app,observed_at:now+1},now+1),/sample_conflict/);
  const result=await read(scope,now+90000);
  assert.equal(result.health,'unknown');
  assert.equal(result.coverage.fresh,10);
  assert.equal((await read(scope,now+180000)).coverage.fresh,0);
  await assert.rejects(read(production,now));
  receiver.revoke('local-source');
  assert.throws(()=>receiver.accept(key,host,now),/installation_invalid/);
});
