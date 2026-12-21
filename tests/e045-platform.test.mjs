import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {chmodSync,cpSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {issueProduction,confirmProduction,verifyReceipt} from '../deploy/e045/authority.mjs';
import {inspect,pilotControl} from '../deploy/e045/pilot.mjs';
import {PlatformRegistry} from '../p0/platform/registry.mjs';
import {pilotScope} from '../p0/platform/production.mjs';
import {openActivation} from '../p0/platform/activation.mjs';
import {createProposal} from '../tools/monitoring-kit/exchange.mjs';
import {installTest} from '../scripts/release/e039/test-install.mjs';
import {sample} from '../scripts/release/e039/fixture.mjs';

function fixture(t){
  const instance=mkdtempSync(join(realpathSync(tmpdir()),'pilot-'));
  t.after(()=>rmSync(instance,{recursive:true,force:true}));
  const {privateKey:key,publicKey}=generateKeyPairSync('ed25519');
  const pem=publicKey.export({type:'spki',format:'pem'});
  const {testKey:testPem}=installTest(instance);
  const keys={key,pem,testPem},folder=join(instance,'resources-production');
  const run=(action,grant,destination=folder)=>pilotControl({action,grant,destination,pem,testPem,instance});
  return {instance,keys,folder,run};
}

test('E045-C first window ends at the signed boundary, cannot renew itself and leaves no active binding',async t=>{
  const {keys,folder,run}=fixture(t);
  const receipt=issueProduction({...keys,firstWindow:true});
  const {issuedAt,expiresAt,resources}=receipt.grant.approval;
  assert.equal(expiresAt-issuedAt,1800000);
  assert.deepEqual(resources,['wechat-execution']);
  assert.throws(()=>issueProduction({...keys,previous:receipt,firstWindow:true,now:expiresAt}));
  assert.throws(()=>issueProduction({...keys,firstWindow:'true'}));
  await run('authorize-production',receipt.activation);
  let now=expiresAt-1;
  const activate=()=>openActivation(folder,keys.pem,()=>now,'production');
  const binding=activate();
  assert.equal(binding.current(),true);
  now=expiresAt;
  assert.equal(binding.current(),false);
  assert.throws(activate);
  assert.equal(inspect(folder,keys.pem,now).production,'expired');
  const db=new PlatformRegistry(join(folder,'platform.sqlite'));
  try{
    const active=db.collectorPlan(receipt.token,pilotScope,receipt.grant.approval);
    const proposal=createProposal('production','-',resolve('docs/integration/e039/manifest.json'));
    assert.throws(()=>confirmProduction(receipt,keys.pem,proposal,active,now));
  }finally{db.close();}
});

test('E045-C later rotation of an expired pilot preserves queued retry identity and daily usage',async t=>{
  const {instance,keys,folder,run}=fixture(t);
  // A fixed UTC day keeps the trial and subsequent handoff within the same quota.
  let now=Date.UTC(2026,11,21,3);
  t.mock.method(Date,'now',()=>now);
  const first=issueProduction({...keys,firstWindow:true});
  const plan=await run('authorize-production',first.activation);
  const data=sample(plan.planRevision);
  let db=new PlatformRegistry(join(folder,'platform.sqlite'));
  try{assert.equal(db.accept(first.token,data,now,first.grant.approval).status,'stored');}
  finally{db.close();}
  now+=1800001;
  assert.equal((await run('production-status')).production,'expired');
  const later=issueProduction({...keys,previous:first});
  await assert.rejects(run('authorize-production',later.activation,join(instance,'wrong')));
  const stage=join(instance,'next');
  const next=await run('rotate-production',later.activation,stage);
  assert.equal(next.planRevision,plan.planRevision);
  assert.equal(next.generation,2);
  assert.equal(next.remaining,319);
  db=new PlatformRegistry(join(stage,'platform.sqlite'));
  try{
    assert.throws(()=>db.collectorPlan(first.token,pilotScope,first.grant.approval));
    assert.equal(db.accept(later.token,data,now,later.grant.approval).status,'duplicate');
  }finally{db.close();}
  assert.equal(inspect(stage,keys.pem).remaining,319);
});

test('E045-B requires a distinct issuer and a signed, current plan before minimal handoff',async t=>{
  const {keys,folder,run}=fixture(t);
  assert.throws(()=>issueProduction({...keys,testPem:keys.pem}));
  const receipt=issueProduction(keys),{activation,grant,token}=receipt;
  assert.equal(activation.approval.expiresAt-activation.approval.issuedAt,30*86400000);
  assert.throws(()=>verifyReceipt({...receipt,grant:activation,pem:keys.pem}));
  assert.throws(()=>verifyReceipt({...receipt,token:activation.reader,pem:keys.pem}));
  await assert.rejects(run('rotate-production',activation));
  await assert.rejects(run('authorize-production',{...activation,reader:token}));
  await assert.rejects(run('authorize-production',issueProduction({...keys,now:Date.now()-900001}).activation));
  assert.deepEqual(await run('validate-authorize-production',activation),{ok:true});
  assert.deepEqual(await run('production-status'),{production:'absent'});
  await run('authorize-production',activation);
  await assert.rejects(run('authorize-production',activation));
  const proposal=createProposal('production','-',resolve('docs/integration/e039/manifest.json'));
  const db=new PlatformRegistry(join(folder,'platform.sqlite'));
  try{
    const active=db.collectorPlan(token,pilotScope,grant.approval);
    assert.equal(confirmProduction(receipt,keys.pem,proposal,active).authenticatedPlan,true);
    for(const change of [{environment:'test'},{plan_revision:'0'.repeat(64)},{revision:'1.2.0'}])
      assert.throws(()=>confirmProduction(receipt,keys.pem,proposal,{...active,...change}));
    assert.throws(()=>confirmProduction(receipt,keys.pem,proposal,active,grant.approval.expiresAt));
    assert.equal(inspect(folder,keys.pem,grant.approval.expiresAt).production,'expired');
  }finally{db.close();}
});

test('E045-B rotation preserves quota and the test installation, restore strips production authority, revoke is terminal',async t=>{
  const {keys,folder,instance,run}=fixture(t);
  const baseline=()=>['platform.sqlite','activation.json'].map(f=>readFileSync(join(instance,'resources',f)));
  const initial=baseline(),old=issueProduction({...keys,now:Date.now()-2000});
  const early=issueProduction({...keys,previous:old,now:Date.now()-1000});
  const plan=await run('authorize-production',old.activation);
  const data=sample(plan.planRevision),open=()=>new PlatformRegistry(join(folder,'platform.sqlite'));
  let db=open();
  try{assert.equal(db.accept(old.token,data,Date.now(),old.grant.approval).status,'stored');}
  finally{db.close();}
  const stage=join(instance,'stage');
  await assert.rejects(run('rotate-production',early.activation,stage));
  await assert.rejects(run('rotate-production',issueProduction(keys).activation,stage));
  await delay(5);
  const newer=issueProduction({...keys,previous:old});
  const rotated=await run('rotate-production',newer.activation,stage);
  assert.equal(rotated.generation,2);
  assert.equal(rotated.remaining,319);
  renameSync(folder,join(instance,'old'));
  renameSync(stage,folder);
  db=open();
  try{
    assert.throws(()=>db.accept(old.token,data,Date.now(),old.grant.approval));
    assert.throws(()=>db.diagnostics(old.activation.reader,Date.now(),old.grant.approval));
    assert.equal(db.accept(newer.token,data,Date.now(),newer.grant.approval).status,'duplicate');
  }finally{db.close();}
  const copy=join(instance,'restore');
  mkdirSync(copy,{mode:0o700});
  cpSync(folder,join(copy,'resources-production'),{recursive:true});
  chmodSync(join(copy,'resources-production'),0o700);
  execFileSync('python3',['-I','-B','-c',"import runpy,sys,pathlib;runpy.run_path('deploy/e034/worker.py')['isolate_production'](pathlib.Path(sys.argv[1]))",copy]);
  assert.equal(inspect(join(copy,'resources-production'),keys.pem).production,'revoked');
  assert.equal(inspect(folder,keys.pem).remaining,319);
  assert.equal((await run('revoke-production',undefined,stage)).production,'revoked');
  renameSync(folder,join(instance,'old-two'));
  renameSync(stage,folder);
  await assert.rejects(run('rotate-production',newer.activation,stage));
  await assert.rejects(run('authorize-production',old.activation,stage));
  assert.deepEqual(baseline(),initial);
});

test('E045-B review refuses wrong builds, stale checks, unpaired archives, activation and incomplete recovery',async()=>{
  const {reviewField}=await import('../scripts/release/e045/admission.mjs');
  const now=1800000000000,release='fixture',scope='vite-ai/production';
  const both=value=>({host:value,application:value});
  const MiB=Object.fromEntries(['memory','swap','available','free','webRss','receiver','history']
    .map(k=>[k,{min:0,max:25,last:12,delta:1}]));
  const stamp={release,scope,observedAt:now,serviceStartedAtMs:now-86400001};
  const b={...stamp,format:1,serviceMinutes:1440,restarts:0,productionV2:false,pilot:{state:'absent'},
    evidence:'observed',gaps:[],test:{state:'configured',revision:'1.2.0',route:true,expiresAt:now+600000},
    operating:{state:'recent',day:'observed',minutes:1440,reasons:[],maxGapMs:61000,
      arrivalGaps:{resolution:'committed_arrivals',host:null,application:null},
      pressureEvictions:0,lostHistoryGroups:0,window24h:{samples:1440,missingMinutes:0,
        recentHostSamples:1440,recentApplicationSamples:1440,pressureSamples:0,processChanges:0},MiB},
    rotations:{currentRun:both({archived:true,retired:720,at:now-3000})},streams:both({ageSeconds:30})};
  const arch={...stamp,journal:{discarded:0},signedToolLog:'observed',currentRun:b.rotations.currentRun,
    channels:both({matchesFloor:true,verifiedRows:720,latestFileMs:now-3000})};
  const cold={observedAt:now,isolated:true,cutover:false,ledger:'matched_at_check',
    witness:{release,scope,pending:false,archives:2,backupAtMs:now-30000,
      databases:['identity.sqlite','monitoring.sqlite','receiver.sqlite','trends.sqlite','resources/platform.sqlite']}};
  const seal=structuredClone(cold.witness);
  const check=(x=b,y=arch,z=cold,t=now)=>reviewField(release,x,y,z,t,seal);
  assert.deepEqual(check(),[]);
  const end=now-90000000;
  const expired={state:'expired',generation:1,revision:'1.0.0',issuedAt:end-1800000,
    committedAt:end-1740000,lastReceivedMs:end-300000,expiresAt:end};
  const post=structuredClone(cold);
  post.witness.databases.push('resources-production/platform.sqlite');
  const after=(delta={},w=post,patch={})=>reviewField(release,{...b,pilot:{...expired,...delta},...patch},
    arch,w,now,w.witness,true);
  assert.deepEqual(after(),[]);
  assert(check({...b,pilot:expired}).includes('not_first_enrollment'));
  for(const x of [{generation:2},{state:'absent'},{state:'revoked'},{state:'configured'},
    {issuedAt:end-30*86400000},{lastReceivedMs:end},{lastReceivedMs:null}])
    assert(after(x).includes('missing_expired_first_window'));
  assert(after({},cold).includes('missing_window_backup'));
  assert(after({},post,{restarts:1}).includes('day_or_resources'));
  for(const patch of [{release:'old'},{restarts:1},{productionV2:null},{serviceStartedAtMs:now-86400000+1},
    {pilot:{state:'configured'}},{test:{state:'expired'}},{scope:'vite-ai/test'},{streams:both({ageSeconds:180})}])
    assert(check({...b,...patch}).length);
  assert(check(b,{...arch,observedAt:now-1}).includes('archive_pair'));
  assert(check(b,{...arch,currentRun:{}}).includes('archive_pair'));
  for(const patch of [{MiB:{...MiB,swap:null}},{MiB:{...MiB,free:{}}},{maxGapMs:90001},
    {arrivalGaps:{...b.operating.arrivalGaps,host:{durationMs:180001}}},
    {window24h:{...b.operating.window24h,recentApplicationSamples:1439}}])
    assert(check({...b,operating:{...b.operating,...patch}}).includes('day_or_resources'));
  assert(reviewField(release,b,arch,cold,now).includes('cold_recheck'));
  assert(check(b,arch,{...cold,witness:{...seal,archives:3}}).includes('cold_recheck'));
  assert(check(b,arch,{...cold,cutover:true}).includes('cold_recheck'));
  assert(check(b,arch,cold,now+180000).includes('refresh_observation'));
});

test('E045 phases keep incomplete evidence and missing inputs separate without exporting values',async()=>{
  const {reviewPhases,pendingPhases}=await import('../scripts/release/e045/admission.mjs');
  const {readJson}=await import('../scripts/lib/foundation.mjs');
  const plan=readJson('config/phase-gates.json'),template=readJson('config/inputs.example.json');
  const supplied={inputs:[{id:'target_os',value:'do-not-export'},{id:'target_disk_gib',value:0}]};
  plan.phases[1].tasks[0].status='in_progress';
  plan.phases[1].tasks[0].evidence=['missing-acceptance-proof'];
  const result=reviewPhases(plan,template,supplied);
  assert(result[0].inputs.includes('target_disk_gib')&&result[0].inputs.includes('watchdog_service'));
  assert(!result[0].inputs.includes('target_os')&&!JSON.stringify(result).includes('do-not-export'));
  assert(result[1].evidenceGaps.includes('P1-01'));
  assert.deepEqual(pendingPhases(result),['P0','P1']);
  const clear={phase:'P0',pending:[],inputs:[],evidenceGaps:[]};
  assert.deepEqual(pendingPhases([clear]),[]);
  for(const key of ['pending','inputs','evidenceGaps'])
    assert.deepEqual(pendingPhases([{...clear,[key]:['unconfirmed']}]),['P0']);
});
