import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {existsSync,mkdtempSync,readFileSync,realpathSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {registerProduct,activateMetrics,revokeMetrics} from '../p0/beta/operator.mjs';
import {openCatalog,productLimit} from '../p0/beta/catalog.mjs';
import {changeIntake,managerAccess} from '../p0/beta/intake.mjs';
import {HostReceiver} from '../p0/collector/receiver.mjs';
import {IdentityStore} from '../p0/identity/store.mjs';
import {readBusinessMonitoring} from '../p0/identity/monitoring.mjs';
import {productRepository} from '../p0/alpha/overview.mjs';
import {evaluateProduct} from '../p0/alpha/product.mjs';
import {deadlines} from '../p0/alpha/diagnostic-panel.js';
import {readDiagnostics} from '../p0/alpha/diagnostics.mjs';
import {createProposal} from '../tools/monitoring-kit/exchange.mjs';
import {PlatformRegistry} from '../p0/platform/registry.mjs';
import {openActivation,digest} from '../p0/platform/activation.mjs';

const origin='https://localhost:8844';
const fixture=name=>JSON.parse(readFileSync('docs/integration/beta/'+name+'.json'));
const registration=fixture('product'),policy=fixture('policy'),reject=fixture('rejections');
const scope={businessId:registration.businessId,environment:'test'};
const proposal=createProposal('test','-','docs/integration/beta/manifest.json');

function setup(t) {
  const instance=realpathSync(mkdtempSync(join(tmpdir(),'mily-beta-test-')));
  const file=name=>join(instance,name);
  const identity=new IdentityStore(file('identity.sqlite')),receiver=new HostReceiver(file('receiver.sqlite'));
  const {publicKey,privateKey}=generateKeyPairSync('ed25519'),pem=publicKey.export({type:'spki',format:'pem'});
  const routes=[];
  const open=()=>{
    const catalog=openCatalog({identity,origin},pem,instance);
    routes.push(catalog);
    return catalog;
  };
  identity.enroll({subjects:['operator','viewer'],businesses:[],grants:[]});
  const login=user=>identity.redeem(identity.issue(user,user+':'+Buffer.alloc(32,5).toString('base64'))).token;
  const operator=login('operator'),viewer=login('viewer');
  const activate=(spec=policy,p=proposal,output=spec.businessId+'.key',generation=0)=>
    activateMetrics(instance,spec,p,privateKey,file(output),generation);
  t.after(()=>{
    routes.forEach(c=>c.close());
    identity.close();
    receiver.close();
    rmSync(instance,{recursive:true,force:true});
  });
  return {identity,receiver,instance,file,operator,viewer,activate,open,pem};
}

test('empty enrollment, local product registration and audit fail atomically without granting a second user',t=>{
  const c=setup(t);
  assert.deepEqual(c.identity.readBusinesses(c.operator),[]);
  for(const patch of [{businessId:'../demo'},{environment:'production'},{subject:'missing'},{sql:'invalid'}])
    assert.throws(()=>registerProduct(c.instance,{...registration,...patch}));
  const db=new DatabaseSync(c.file('identity.sqlite'));
  try {
    db.exec("CREATE TRIGGER block BEFORE INSERT ON audit WHEN NEW.action='test.product.enroll' BEGIN SELECT RAISE(ABORT,'denied'); END");
    assert.throws(()=>registerProduct(c.instance,registration),/denied/);
    assert.deepEqual(c.identity.readBusinesses(c.operator),[]);
    db.exec('DROP TRIGGER block');
    registerProduct(c.instance,registration);
    assert.equal(db.prepare("SELECT count(*) n FROM audit WHERE action='test.product.enroll'").get().n,1);
  } finally {db.close();}
  assert.throws(()=>registerProduct(c.instance,{...registration,subject:'viewer'}),/product_exists/);
  assert.deepEqual(c.identity.readBusinesses(c.viewer),[]);
  assert.equal(c.identity.readBusinesses(c.operator)[0].id,registration.businessId);
  c.identity.revoke('operator',scope);
  assert.throws(()=>registerProduct(c.instance,registration),/account_unavailable/);
  assert.deepEqual(c.identity.readBusinesses(c.operator),[]);
});

test('capacity is enforced before the next product can affect existing grants or startup',t=>{
  const c=setup(t);
  for(let i=0;i<productLimit;i++)registerProduct(c.instance,{...registration,businessId:'demo-'+i});
  assert.throws(()=>registerProduct(c.instance,registration),/test_product_limit/);
  const catalog=c.open(),rows=c.identity.readBusinesses(c.operator);
  assert.equal(rows.length,productLimit);
  assert.deepEqual(catalog.decorate(c.operator,rows),rows);
});

test('plan projection never substitutes application checks or business health for host evidence',async t=>{
  const c=setup(t);
  registerProduct(c.instance,registration);
  const now=Date.now();
  const repo=productRepository(c.receiver,true);
  const read=(token=c.operator,at=now)=>readBusinessMonitoring(c.identity,repo,token,scope,()=>at);
  const empty=await read();
  assert.equal(empty.baseProfile,'none');
  assert.equal(empty.coverage.applicable,0);
  assert.equal(empty.health,'unknown');
  await assert.rejects(read(c.viewer),e=>e.status===404);
  const key=c.receiver.provision(fixture('host'));
  const pending=await read();
  assert.equal(pending.baseProfile,'host');
  assert.equal(pending.coverage.applicable,5);
  assert.equal(pending.coverage.fresh,0);
  const sample=JSON.parse(readFileSync('docs/integration/wire/host.json'));
  sample.observed_at=now;
  assert.throws(()=>c.receiver.accept(key,{...sample,values:{...sample.values,...reject.host.values}},now),/invalid_host_value/);
  assert.throws(()=>c.receiver.accept(key,{...sample,environment:'test'},now),/invalid_host_sample/);
  assert.equal(c.receiver.accept(key,sample,now).status,'stored');
  const view=await read();
  assert.equal(view.health,'unknown');
  assert.deepEqual(Object.keys(view.byGroup),['host']);
  assert.equal(view.coverage.fresh,5);
  assert.throws(()=>evaluateProduct({...view,checks:view.checks.slice(1)},now),/invalid_product_checks/);
  assert.equal(evaluateProduct(view,now+180000).coverage.expired,5);
  assert.ok((await read(c.operator,now+180000)).checks.every(row=>row.value===null));
  const report=readDiagnostics({store:c.identity,receiver:c.receiver,rejections:new Map(),planned:true,
    pulse:{report:()=>({status:'unknown'})}},c.operator,scope,now);
  assert.deepEqual(report.streams.map(s=>s.kind),['host']);
  assert.equal(deadlines(report,{id:scope.businessId,environment:'test',baseProfile:'host'}),180000);
  assert.throws(()=>deadlines(report,{id:scope.businessId,environment:'test',baseProfile:'none'}));
  assert.equal(productRepository(c.receiver).read(scope,now).coverage.applicable,12);
  c.receiver.configureApplication(fixture('host').id,{serviceUnit:null,healthProfile:'product-v1',
    taskKey:'delivery-job',ttlMs:180000,heartbeatTtlMs:180000,successTtlMs:3600000,maxBacklog:10,maxPendingAgeSeconds:300});
  assert.equal((await read()).baseProfile,'application');
  c.receiver.revoke(fixture('host').id);
  const revoked=await read();
  assert.equal(revoked.source.state,'revoked');
  assert.ok(revoked.checks.every(row=>row.value===null));
  assert.throws(()=>c.receiver.accept(key,sample,now),e=>e.status===401);
});

test('test approval pins independent scope, exact reviewed bytes, limits and exclusive token output',t=>{
  const c=setup(t);
  assert.throws(()=>c.activate(),/reader_not_authorized/);
  registerProduct(c.instance,registration);
  for(const patch of [{environment:'production'},{businessId:'other'},{subject:'viewer'},{maxDailyPoints:1535},
    {maxSeries:1},{manifestSha256:'a'.repeat(64)},{installationId:'../wrong'}])
    assert.throws(()=>c.activate({...policy,...patch}));
  const bad=structuredClone(proposal);
  Object.assign(bad.samples[1],reject.ratio);
  assert.throws(()=>c.activate(policy,bad),/invalid_ratio_counts/);
  const future=structuredClone(proposal);
  Object.assign(future.samples[0],reject.task);
  assert.throws(()=>c.activate(policy,future),/invalid_task_clock/);
  const token=c.file('demo-queue.key');
  assert.equal(existsSync(token),false);
  writeFileSync(token,'kept');
  assert.throws(()=>c.activate(),e=>e.code==='EEXIST');
  assert.equal(readFileSync(token,'utf8'),'kept');
  assert.equal(existsSync(c.file('test-products/demo-queue')),false);
});

async function route(catalog,path,credential,body,duringUpload,ref) {
  const payload=body?Buffer.from(JSON.stringify(body)):null;
  const headers={host:new URL(origin).host,...(ref?{origin,'x-mily-session-ref':ref}:{}),...(path.startsWith('/monitor/')?
    {cookie:'__Host-mily_monitor='+credential,'sec-fetch-site':'same-origin','x-mily-request':'monitor'}:
    {authorization:'Bearer '+credential}),...(payload?{'content-length':String(payload.length),'content-type':'application/json'}:{})};
  const parts=duringUpload?(async function*(){yield payload;duringUpload();})():payload?[payload]:[];
  const request=Object.assign(Readable.from(parts),{url:path,method:payload?'POST':'GET',headers,
    headersDistinct:Object.fromEntries(Object.entries(headers).map(([key,value])=>[key,[value]])),
    socket:{encrypted:true,servername:'localhost'}});
  const res={setHeader(){},writeHead(status){this.status=status;},end(data){this.result=JSON.parse(data);}};
  await catalog.handle(request,res,()=>{res.status=404;});
  return res;
}

test('management can revoke only the signed direct installation and the receiver drops the old key',async t=>{
  const c=setup(t);
  registerProduct(c.instance,registration);
  c.activate();
  managerAccess(c.instance,scope,'viewer',true);
  const catalog=c.open(),ref=c.identity.describeSession(c.viewer).sessionRef;
  const read=async()=>(await route(catalog,'/monitor/api/intake',c.viewer,null,null,ref)).result.products[0];
  const row=await read();
  assert.equal(row.invitation.state,'direct_installation');
  assert.equal(row.invitation.collector,true);
  const revoke=id=>route(catalog,'/monitor/api/intake/demo-queue/test/revoke-direct',c.viewer,{guard:row.guard,id},null,ref);
  assert.equal((await revoke('demo-other')).status,409);
  const active=()=>route(catalog,'/v2/plans/active',readFileSync(c.file('demo-queue.key'),'utf8'));
  assert.ok((await active()).result.revision);
  assert.equal((await revoke(policy.installationId)).result.updated,true);
  assert.equal((await active()).status,401);
  const after=await read();
  assert.equal(after.invitation.collector,false);
  assert.equal(after.invitation.reader,false);
  assert.equal(after.audit[0].action,'revoke-direct');
});

test('directly approved v2 batches recheck a platform hold after body upload and before committing',async t=>{
  const c=setup(t);
  registerProduct(c.instance,registration);
  const {planRevision}=c.activate();
  const token=readFileSync(c.file('demo-queue.key'),'utf8'),routes=c.open();
  const body={schema_version:2,plan_revision:planRevision,stream_id:'1'.repeat(32),sequence:1,
    events:[{definition_id:'delivery_job',definition_version:'1.0.0',resource_key:'delivery-job',sample:proposal.samples[0]}]};
  const submit=mutate=>route(routes,'/collector/v2/batches',token,body,mutate);
  const stop=()=>changeIntake(c.instance,scope,'pause','business',0,'maintenance');
  assert.equal((await submit(stop)).status,403);
  assert.equal((await route(routes,'/v2/plans/active',token)).status,403);
  changeIntake(c.instance,scope,'resume','business',1,'cleared');
  assert.equal((await submit()).result.status,'stored');
  assert.equal((await submit()).result.status,'duplicate');
});

test('same stream and metric names on independent products remain scoped through retry, restart and revocation',async t=>{
  const c=setup(t);
  const products=['demo-queue','demo-other'].map(id=>{
    registerProduct(c.instance,{...registration,businessId:id});
    const manifest_json=proposal.manifest_json.replace('demo-queue',id),sha=digest(manifest_json);
    const spec={...policy,businessId:id,installationId:id+'-metrics',manifestSha256:sha};
    const approval=c.activate(spec,{...proposal,manifest_json,manifest_sha256:sha});
    const keyFile=c.file(id+'.key'),key=readFileSync(keyFile,'utf8');
    assert.equal(statSync(keyFile).mode&0o077,0);
    assert.ok(!JSON.stringify(approval).includes(key));
    assert.equal(approval.reported,false);
    return {key,plan:approval.planRevision,path:'/monitor/api/businesses/'+id+'/test/resources'};
  });
  let catalog=c.open();
  const [a,b]=products;
  const post=(key,batch)=>route(catalog,'/collector/v2/batches',key,batch);
  const get=(p,user=c.operator)=>route(catalog,p.path,user);
  const now=Date.now(),batch={schema_version:2,plan_revision:a.plan,stream_id:'1'.repeat(32),sequence:1,
    events:JSON.parse(proposal.manifest_json).definitions.map((def,i)=>({definition_id:def.id,definition_version:def.version,
      resource_key:def.resource,sample:{...proposal.samples[i],observed_at:now,...(i?
        {window_start:now-900000,window_end:now,counts:{sent:17,failed:2,unknown:1}}:{last_heartbeat_at:now})}}))};
  assert.equal((await get(a,c.viewer)).status,404);
  assert.equal((await post(b.key,batch)).status,409);
  assert.equal((await post('f'.repeat(64),batch)).status,401);
  const invalid=structuredClone(batch);
  invalid.events[0].sample.last_success_at=now+reject.task.last_success_at-proposal.samples[0].observed_at;
  assert.equal((await post(a.key,invalid)).status,400);
  assert.equal((await get(a)).result.coverage.missing,2);
  assert.equal((await post(a.key,batch)).result.status,'stored');
  assert.equal((await get(b)).result.coverage.missing,2);
  const second=structuredClone(batch);
  second.plan_revision=b.plan;
  second.events[1].sample.counts={sent:0,failed:0,unknown:0};
  assert.equal((await post(b.key,second)).result.status,'stored');
  catalog.close();
  catalog=c.open();
  assert.equal((await post(a.key,batch)).result.status,'duplicate');
  assert.equal((await get(a)).result.checks[1].value.ratio,.85);
  assert.equal((await get(b)).result.checks[1].quality,'no_samples');
  assert.throws(()=>revokeMetrics(c.instance,'demo-queue','demo-other-metrics',c.pem));
  revokeMetrics(c.instance,'demo-queue',policy.installationId,c.pem);
  assert.equal((await post(a.key,batch)).status,401);
  assert.notEqual((await get(a)).status,200);
  assert.equal((await post(b.key,second)).result.status,'duplicate');
  assert.equal((await get(b)).status,200);
});

test('renewal uses the current generation and cannot change quotas or revive revoked access',async t=>{
  const c=setup(t);
  registerProduct(c.instance,registration);
  const first=c.activate();
  const key=readFileSync(c.file('demo-queue.key'),'utf8');
  const renew=(generation,patch={},name='second.key')=>c.activate({...policy,...patch},proposal,name,generation);
  assert.throws(()=>renew(2),/grant_conflict/);
  assert.throws(()=>renew(1,{maxDailyPoints:1801}),/renewal_quota_changed/);
  assert.throws(()=>renew(1,{installationId:'other'}),/renewal_scope_changed/);
  assert.throws(()=>renew(1,{},'demo-queue.key'),e=>e.code==='EEXIST');
  assert.equal(existsSync(c.file('second.key')),false);
  const second=renew(1);
  assert.equal(second.planRevision,first.planRevision);
  assert.equal(second.generation,2);
  assert.throws(()=>renew(1,{},'third.key'),/grant_conflict/);
  const catalog=c.open(),active='/v2/plans/active';
  assert.equal((await route(catalog,active,key)).status,401);
  assert.equal((await route(catalog,active,readFileSync(c.file('second.key'),'utf8'))).status,200);
  catalog.close();
  revokeMetrics(c.instance,scope.businessId,policy.installationId,c.pem);
  assert.throws(()=>renew(2,{},'third.key'),/grant_revoked/);
  assert.equal(existsSync(c.file('third.key')),false);
});

test('UTC point exhaustion on one plan cannot charge the identical installation in another environment',t=>{
  const c=setup(t),now=Date.now();
  const create=environment=>{
    registerProduct(c.instance,{...registration,environment});
    const p={...policy,environment,maxDailyPoints:1536};
    const active=c.activate(p,{...proposal,environment},environment+'.key');
    const dir=c.file(environment+'-products/'+registration.businessId+'/resources');
    const {approval,database}=openActivation(dir,c.pem,Date.now,environment);
    const key=readFileSync(c.file(environment+'.key'),'utf8'),db=new PlatformRegistry(database);
    t.after(()=>db.close());
    const send=sequence=>db.accept(key,{schema_version:2,plan_revision:active.planRevision,stream_id:'e'.repeat(32),
      sequence,events:[{definition_id:'delivery_job',definition_version:'1.0.0',resource_key:'delivery-job',
        sample:{...proposal.samples[0],observed_at:now-2000+sequence,last_heartbeat_at:now-2000+sequence}}]},now,approval);
    return {send,dir};
  };
  const a=create('test'),b=create('staging');
  assert.throws(()=>openActivation(b.dir,c.pem,Date.now,'test'),/invalid_activation/);
  for(let i=1;i<=1536;i++)assert.equal(a.send(i).status,'stored');
  assert.throws(()=>a.send(1537),/write_limit/);
  assert.equal(a.send(1536).status,'duplicate');
  assert.equal(b.send(1537).status,'stored');
  const catalog=c.open();
  const usage=environment=>catalog.diagnostics(c.operator,{...scope,environment},now).utcPoints.used;
  assert.equal(usage('test'),1536);
  assert.equal(usage('staging'),1);
});
