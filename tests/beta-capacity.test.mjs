import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {capacity,measure} from '../scripts/beta/capacity.mjs';

test('mily-os disk projection includes coexisting snapshot and recovery, never certifies the target',()=>{
  const plan=capacity(10);
  assert.equal(plan.capacityValidated,false);
  assert.equal(plan.targetMiB,10240);
  assert.equal(plan.single.duringRestore.neededMiB,456);
  assert.equal(plan.pair.duringRestore.neededMiB,840);
  assert.equal(plan.registrationLimits.withSnapshot.remainingMiB,2000);
  assert.equal(plan.registrationLimits.duringRestore.remainingMiB,-2120);
  assert.equal(capacity(null).pair.duringRestore.remainingMiB,null);
  for(const invalid of ['10',0,-1,Infinity,NaN])assert.throws(()=>capacity(invalid),/invalid_target_disk_gib/);
});

test('offline inventory aggregates both environments, rounds up other data and refuses unsafe or mismatched files',t=>{
  const dir=mkdtempSync(join(tmpdir(),'mily-capacity-'));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  function create(name,pages=4096){
    const path=join(dir,name);
    mkdirSync(dirname(path),{recursive:true});
    const db=new DatabaseSync(path);
    try{db.exec('PRAGMA page_size='+pages+'; CREATE TABLE t(n)');}finally{db.close();}
  }
  for(const name of ['test','staging'])create(name+'-products/private/resources/platform.sqlite');
  create('trends.sqlite');
  create('hosts/private.sqlite');
  writeFileSync(join(dir,'private.log'),'private');
  const report=capacity(null,measure(dir));
  assert.equal(report.measured.hosts,1);
  assert.equal(report.measured.plans,2);
  assert.equal(report.measured.otherBytes,7);
  assert.equal(report.measured.projection.duringRestore.neededMiB,651);
  assert.doesNotMatch(JSON.stringify(report),/private|sqlite/);
  create('hosts/other.sqlite',8192);
  assert.throws(()=>measure(dir),/unsupported_page_size/);
  symlinkSync(dir,join(dir,'link'));
  assert.throws(()=>measure(dir),/Symlinks refused/);
});
