import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,realpathSync,lstatSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {issuer,sample} from '../scripts/release/e039/fixture.mjs';
import {senderEnvelope} from '../deploy/e039/handoff.mjs';
import {stagePilot} from '../deploy/e039/provision.mjs';
import {PlatformRegistry} from '../p0/platform/registry.mjs';
import {digest,openActivation} from '../p0/platform/activation.mjs';
import {pilotScope} from '../p0/platform/production.mjs';

async function setup(t) {
  const root=mkdtempSync(join(realpathSync(tmpdir()),'mily-e045-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const owner=issuer(),pem=owner.pem,testPem=issuer().pem;
  const {grant:activation,collector}=owner.issue();
  const source=join(root,'initial');
  await stagePilot({destination:source,grant:activation,pem,action:'enroll'});
  const registry=new PlatformRegistry(join(source,'platform.sqlite'));
  const active=registry.collectorPlan(collector,pilotScope,activation.approval);
  registry.close();
  return {source,root,owner,options:{activation,collector,pem,testPem,active}};
}

test('E045 A projection has exactly the two signed fields. B receives no raw collector token',async t=>{
  const {options}=await setup(t);
  const result=senderEnvelope(options);
  const {activation,collector}=options;
  assert.deepEqual(JSON.parse(result.grant),{approval:activation.approval,signature:activation.signature});
  assert.equal(result.grantSha256,digest(result.grant));
  assert.equal(result.collector,collector);
  assert(!JSON.stringify(result).includes(activation.reader));
  assert(!result.grant.includes(collector));
  assert(!JSON.stringify(activation).includes(collector));
});

test('E045 cannot hand out a test identity, another plan, reader, expired or altered grant',async t=>{
  const {options}=await setup(t);
  const {active,activation,pem,testPem}=options;
  function denied(change){assert.throws(()=>senderEnvelope({...options,...change}));}
  denied({testPem:pem});
  denied({pem:testPem,testPem:pem});
  denied({activation:{...activation,extra:true}});
  denied({activation:{...activation,signature:'invalid'}});
  denied({activation:{...activation,reader:options.collector}});
  denied({collector:activation.reader});
  denied({collector:options.collector+'\n'});
  denied({collector:'0'.repeat(64)});
  denied({now:activation.approval.issuedAt-1});
  denied({now:activation.approval.expiresAt});
  for(const patch of [{environment:'test'},{revision:'1.2.0'},{project_key:'other'},
    {plan_revision:'0'.repeat(64)},{manifest_sha256:'0'.repeat(64)},{state:'revoked'},
    {base_sha256:'0'.repeat(64)},{unexpected:true}])denied({active:{...active,...patch}});
});

test('E045 revoke both roles, reject stale reads, writes and exact retries, retain quota and audit',async t=>{
  const {source,root,options}=await setup(t);
  const {collector,activation:{approval,reader},pem}=options;
  const initial=new PlatformRegistry(join(source,'platform.sqlite'));
  const batch=sample(approval.planRevision);
  try{
    assert.equal(initial.accept(collector,batch,Date.now(),approval).status,'stored');
    assert.equal(initial.diagnostics(reader,Date.now(),approval).utcPoints.used,1);
  }finally{initial.close();}
  const destination=join(root,'revoked');
  const result=await stagePilot({source,destination,pem,action:'revoke'});
  assert.equal(result.enabled,false);
  assert.equal(result.switched,false);
  assert(!lstatSync(join(destination,'activation.json'),{throwIfNoEntry:false}));
  assert.throws(()=>openActivation(destination,pem,Date.now,'production'));
  const revoked=new PlatformRegistry(join(destination,'platform.sqlite'));
  try{
    for(const role of ['reader','collector']){
      const history=revoked.grantHistory(pilotScope.installationId,role);
      assert.equal(history[0].action,'revoke');
      assert.equal(history[0].generation,2);
    }
    for(const f of [
      ()=>revoked.collectorPlan(collector,pilotScope,approval),
      ()=>revoked.accept(collector,batch,Date.now(),approval),
      ()=>revoked.accept(collector,sample(approval.planRevision,Date.now(),2),Date.now(),approval),
      ()=>revoked.dashboard(reader,Date.now(),approval),
      ()=>revoked.diagnostics(reader,Date.now(),approval)
    ])assert.throws(f,/unauthorized/);
  }finally{revoked.close();}
  const db=new DatabaseSync(join(destination,'platform.sqlite'),{readOnly:true});
  try{
    assert.equal(db.prepare('SELECT points FROM e033_usage WHERE installation=?')
      .get(pilotScope.installationId).points,1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM e033_roles WHERE installation=?')
      .get(pilotScope.installationId).n,0);
  }finally{db.close();}
});
