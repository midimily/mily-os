// The platform's hold is separate from the publisher's switch and the
// collector credential. Only local operators and explicitly scoped managers may change it.
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {demand} from '../identity/policy.mjs';
import {safe} from './invite.mjs';

const flags={all:1,host:2,business:4};
const reasons=['maintenance','quota','security','review'];
function scopeKey({businessId,environment}){
  demand(typeof businessId==='string'&&/^[a-z][a-z0-9_-]{0,63}$/.test(businessId)&&
    ['test','staging'].includes(environment),400,'invalid_test_scope');
  return [businessId,environment];
}

// Called in the registration transaction; absence of a row is never permission.
export function registerIntake(db,scope){
  db.exec(`CREATE TABLE IF NOT EXISTS beta_intake (
    product TEXT NOT NULL, environment TEXT NOT NULL,
    mask INTEGER NOT NULL CHECK(mask BETWEEN 0 AND 7),
    epoch INTEGER NOT NULL CHECK(epoch>=0), changed INTEGER NOT NULL,
    PRIMARY KEY(product,environment),
    FOREIGN KEY(product,environment) REFERENCES businesses(id,environment)
  ) STRICT`);
  db.exec(`CREATE TABLE IF NOT EXISTS beta_managers(
    subject TEXT NOT NULL REFERENCES users(subject),product TEXT NOT NULL,environment TEXT NOT NULL,
    generation INTEGER NOT NULL, PRIMARY KEY(subject,product,environment),
    FOREIGN KEY(product,environment) REFERENCES beta_intake(product,environment)
  ) STRICT`);
  db.prepare('INSERT INTO beta_intake VALUES(?,?,0,0,0)').run(...scopeKey(scope));
}

function read(db,scope){
  const row=db.prepare(`SELECT mask,epoch,changed FROM beta_intake JOIN businesses
    ON product=businesses.id AND beta_intake.environment=businesses.environment
    WHERE product=? AND beta_intake.environment=?`).get(...scopeKey(scope));
  demand(row&&Number.isSafeInteger(row.mask)&&row.mask>=0&&row.mask<=7&&
    Number.isSafeInteger(row.epoch)&&row.epoch>=0,403,'intake_not_registered');
  const {mask,epoch,changed}=row;
  return {mask,epoch,changedAt:changed||null,holds:Object.keys(flags).filter(k=>mask&flags[k]),
    hostPaused:Boolean(mask&(flags.all|flags.host)),businessPaused:Boolean(mask&(flags.all|flags.business))};
}

function connect(instance,readOnly=false){
  const file=join(instance,'identity.sqlite');
  safe(file);
  const db=new DatabaseSync(file,{readOnly});
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=500; PRAGMA foreign_keys=ON');
  return db;
}

// Serialize the final synchronous write with the operator's change in the
// identity store. Never hold this lock while a request body is in flight.
function transaction(db,fn){
  db.exec('BEGIN IMMEDIATE');
  try{
    const result=fn(db);
    db.exec('COMMIT');
    return result;
  }catch(error){
    if(db.isTransaction)db.exec('ROLLBACK');
    throw error;
  }
}

function serialized(db,scope,fn){
  return transaction(db,()=>fn(read(db,scope),db));
}

const scopeJson=({businessId,environment})=>JSON.stringify([{businessId,environment}]);
export function recordAction(db,scope,actor,action,detail={}){
  const log=db.prepare('INSERT INTO audit(at,actor,action,scopes_json,target) VALUES(?,?,?,?,?)')
    .run(Math.floor(Date.now()/1000),actor,'test.intake.'+action,scopeJson(scope),JSON.stringify(detail));
  demand(log.changes===1,503,'intake_audit_failed');
  return log.lastInsertRowid;
}

// Local provisioning only. A new grant has a different generation even when
// the account and target are unchanged, invalidating any open confirmations.
export function managerAccess(instance,scope,subject,grant){
  demand(typeof subject==='string'&&/^[a-z][a-z0-9_]{0,127}$/.test(subject),400,'invalid_manager');
  const db=connect(instance);
  try{
    return serialized(db,scope,()=>{
      const [product,env]=scopeKey(scope);
      const generation=recordAction(db,scope,'local-operator',grant?'grant':'revoke',{subject});
      if(grant){
        demand(db.prepare('SELECT 1 FROM users WHERE subject=? AND enabled=1 AND sync_pending=0').get(subject)&&
          !db.prepare('SELECT 1 FROM grants WHERE subject=? AND business_id=? AND environment=?').get(subject,product,env),
          403,'separate_manager_required');
        db.prepare('INSERT INTO beta_managers VALUES(?,?,?,?)').run(subject,product,env,generation);
      }else{
        demand(db.prepare('DELETE FROM beta_managers WHERE subject=? AND product=? AND environment=?')
          .run(subject,product,env).changes===1,404,'manager_not_found');
      }
      return {businessId:product,environment:env,subject,manager:grant};
    });
  }finally{db.close();}
}

export function auditedOperation(instance,scope,action,fn){
  const db=connect(instance);
  try{
    return serialized(db,scope,()=>{
      recordAction(db,scope,'local-operator',action,action==='host'?{id:scope.id}:{});
      return fn(db);
    });
  }finally{db.close();}
}

export function openIntake(instance){
  const db=connect(instance);
  return {
    close:()=>{if(db.isOpen)db.close();},
    read:scope=>read(db,scope),
    transaction:fn=>transaction(db,fn),
    serialized:(scope,fn)=>serialized(db,scope,fn),
    write:(scope,kind,fn)=>serialized(db,scope,state=>{
      demand((kind==='host'||kind==='business')&&!state[kind+'Paused'],403,'operator_paused');
      return fn();
    })
  };
}

export function applyIntake(db,scope,state,action,kind,epoch,reason,actor){
  demand(Object.hasOwn(flags,kind)&&typeof kind==='string'&&Number.isSafeInteger(epoch)&&epoch>=0&&
    (action==='pause'?reasons.includes(reason):action==='resume'&&reason==='cleared'),400,'invalid_intake_action');

  demand(epoch===state.epoch,409,'stale_intake_epoch');
  const mask=action==='pause'?state.mask|flags[kind]:state.mask&~flags[kind];
  demand(mask!==state.mask,409,'invalid_intake_transition');
  const now=Date.now(),key=scopeKey(scope);
  demand(db.prepare('UPDATE beta_intake SET mask=?,epoch=epoch+1,changed=? WHERE product=? AND environment=? AND epoch=?')
    .run(mask,now,...key,epoch).changes===1,409,'stale_intake_epoch');
  recordAction(db,scope,actor,action,{kind,reason,epoch:epoch+1});
  return {businessId:key[0],environment:key[1],...read(db,scope)};
}

export function changeIntake(instance,scope,action,kind,epoch,reason){
  const db=connect(instance);
  try{
    return serialized(db,scope,state=>applyIntake(db,scope,state,action,kind,epoch,reason,'local-operator'));
  }finally{db.close();}
}

export function intakeStatus(instance,scope){
  const [businessId,environment]=scopeKey(scope);
  const db=connect(instance,true);
  try{
    db.exec('BEGIN');
    const state=read(db,scope);
    const history=db.prepare(`SELECT at,actor,action,target FROM audit WHERE scopes_json=?
      AND action IN ('test.intake.pause','test.intake.resume') ORDER BY sequence DESC LIMIT 8`)
      .all(JSON.stringify([{businessId,environment}])).map(row=>{
        const {kind,reason,epoch}=JSON.parse(row.target);
        demand(Object.hasOwn(flags,kind)&&[...reasons,'cleared'].includes(reason)&&Number.isSafeInteger(epoch),503,'invalid_intake_audit');
        return {at:row.at*1000,actor:row.actor,action:row.action.slice('test.intake.'.length),kind,reason,epoch};
      });
    return {businessId,environment,...state,history};
  }finally{db.close();}
}
