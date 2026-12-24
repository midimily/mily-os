import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {IdentityStore} from '../p0/identity/store.mjs';
import {registerProduct} from '../p0/beta/operator.mjs';
import {changeIntake,intakeStatus,openIntake} from '../p0/beta/intake.mjs';
import {hostStatus,openHostPool,provisionHost,withHost} from '../p0/collector/host-pool.mjs';

const scope={businessId:'demo-queue',environment:'test'};
const stage={...scope,environment:'staging'},other={...scope,businessId:'other'};
function setup(t){
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'mily-intake-')));
  const file=join(dir,'identity.sqlite');
  const identity=new IdentityStore(file);
  identity.enroll({subjects:['op'],businesses:[],grants:[]});
  for(const s of [scope,stage,other])registerProduct(dir,{...s,name:'测试',subject:'op'});
  const db=new DatabaseSync(file);
  const intake=openIntake(dir);
  t.after(()=>{intake.close();db.close();identity.close();rmSync(dir,{force:true,recursive:true});});
  const status=(s=scope)=>intakeStatus(dir,s);
  const pause=(kind,epoch,reason='maintenance',s=scope)=>changeIntake(dir,s,'pause',kind,epoch,reason);
  const resume=(kind,epoch,s=scope)=>changeIntake(dir,s,'resume',kind,epoch,'cleared');
  return {dir,db,intake,status,pause,resume};
}

test('operator decisions reject unknown scopes, stale epochs, unsupported targets and unbounded reasons',t=>{
  const {pause,resume,status}=setup(t);
  for(const bad of [{...scope,environment:'production'},{...scope,businessId:'missing'}, {...scope,businessId:'../bad'}]){
    assert.throws(()=>pause('all',0,'quota',bad));
    assert.throws(()=>status(bad));
  }
  for(const key of ['__proto__','all*','application'])assert.throws(()=>pause(key,0));
  assert.throws(()=>pause('host',0,'private text'));
  assert.throws(()=>resume('business',0),/invalid_intake_transition/);
  assert.equal(pause('business',0,'quota').epoch,1);
  assert.throws(()=>pause('business',1),/invalid_intake_transition/);
  assert.throws(()=>resume('business',0),/stale_intake_epoch/);
  assert.equal(pause('all',1,'security').hostPaused,true);
  assert.equal(resume('all',2).businessPaused,true);
  assert.equal(status().hostPaused,false);
  assert.deepEqual(status(stage).history,[]);
  assert.deepEqual(status(other).holds,[]);
  assert.equal(status().history.length,3);
  assert.equal(resume('business',3).epoch,4);
});

test('failed audit rolls back the transition, a missing control fails closed and the write lock ends on rejection',t=>{
  const {db,pause,status,intake}=setup(t);
  db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON audit WHEN NEW.action='test.intake.pause'
    BEGIN SELECT RAISE(ABORT,'audit unavailable'); END`);
  assert.throws(()=>pause('all',0),/audit unavailable/);
  assert.deepEqual(status().holds,[]);
  assert.equal(status().epoch,0);
  db.exec('DROP TRIGGER refuse');
  intake.write(scope,'host',()=>assert.throws(()=>db.exec('BEGIN IMMEDIATE'),/locked/));
  pause('host',0);
  assert.throws(()=>intake.write(scope,'host',()=>assert.fail()),/operator_paused/);
  assert.equal(intake.write(scope,'business',()=>11),11);
  db.prepare('DELETE FROM beta_intake WHERE product=? AND environment=?').run(scope.businessId,scope.environment);
  assert.throws(()=>intake.write(scope,'business',()=>assert.fail()),/intake_not_registered/);
  assert.equal(intake.write(stage,'business',()=>12),12);
});

test('pausing host intake covers new hosts and in-flight packets but never revives a revoked credential',t=>{
  const {dir,pause,resume,intake}=setup(t);
  const enroll=(s,id)=>{
    let token;
    provisionHost(dir,{...s,id,ttlMs:180000},key=>{token=key;});
    return token;
  };
  const key=enroll(scope,'one'),sibling=enroll(stage,'stage');
  const pool=openHostPool(dir,undefined,intake);
  try{
    const point=JSON.parse(readFileSync('docs/integration/wire/host.json'));
    assert.equal(pool.authenticate(key),'one');
    pause('host',0);
    const next=enroll(scope,'two');
    for(const credential of [key,next]){
      assert.throws(()=>pool.authenticate(credential),/operator_paused/);
      assert.throws(()=>pool.accept(credential,point),/operator_paused/);
      assert.throws(()=>pool.acceptApplication(credential,{}),/operator_paused/);
    }
    assert.equal(pool.accept(sibling,point).status,'stored');
    assert.ok(hostStatus(dir,scope).every(r=>r.lastStoredAt===null));
    withHost(dir,'one',r=>r.revoke('one'));
    resume('host',1);
    assert.throws(()=>pool.accept(key,point),/installation_invalid/);
    assert.equal(pool.accept(next,point).status,'stored');
    assert.deepEqual(hostStatus(dir,scope).map(h=>h.id),['one','two']);
  }finally{pool.close();}
});
