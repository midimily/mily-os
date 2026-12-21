import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {IdentityStore} from '../p0/identity/store.mjs';

const prod={businessId:'vite-ai',environment:'production'};
const sandbox={...prod,environment:'test'};
const subject='operator';
const base={
  subjects:[subject,'tester'],
  businesses:[prod,sandbox].map(({businessId:id,environment})=>({id,environment,name:'微搭AI'})),
  grants:[{subject,...prod},{subject,...sandbox},{subject:'tester',...sandbox}]
};
function fixture(t){
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'e045-identities-'));
  const path=join(dir,'identity.sqlite');
  const store=new IdentityStore(path),sql=new DatabaseSync(path);
  t.after(()=>{store.close();sql.close();rmSync(dir,{recursive:true,force:true});});
  const upstream=subject+':'+randomBytes(32).toString('base64');
  return {path,store,sql,upstream};
}
function workspace(){
  const spec={...prod,subject,requestId:randomUUID(),workspaceId:'content'};
  const proof={subject,workspaceId:spec.workspaceId,title:'合成空间'};
  return {spec,proof};
}

test('E045 P1-01 database constraints, migration re-entry, read scope and restart',t=>{
  const {path,store,sql,upstream}=fixture(t);
  const grants=()=>sql.prepare('SELECT count(*) n FROM grants').get().n;
  assert.throws(()=>store.enroll({...base,grants:[...base.grants,base.grants[0]]}),/UNIQUE/);
  assert.equal(grants(),0);
  assert.throws(()=>store.enroll({...base,grants:[...base.grants,{subject,...prod,businessId:'missing'}]}),/FOREIGN KEY/);
  assert.equal(grants(),0);
  store.enroll(base);
  const claims=store.issue(subject,upstream);
  const {token}=store.redeem(claims);
  const tester=store.redeem(store.issue('tester','tester:'+randomBytes(32).toString('base64'))).token;
  const migrationCount=()=>sql.prepare("SELECT count(*) n FROM audit WHERE actor='local-migration'").get().n;
  const n=migrationCount();
  assert(n>0);
  for(let step=0;step<2;step++){
    const restarted=new IdentityStore(path);
    try{
      assert.equal(sql.prepare('PRAGMA user_version').get().user_version,5);
      assert.equal(migrationCount(),n);
      assert.equal(grants(),3);
      assert.deepEqual(sql.prepare('PRAGMA foreign_key_check').all(),[]);
      assert.throws(()=>restarted.redeem(claims),/invalid_ticket/);
      assert.equal(restarted.beginBusinessMonitoringRead(token,prod).business.environment,'production');
      assert.equal(restarted.beginBusinessMonitoringRead(tester,sandbox).business.environment,'test');
      for(const scope of [prod,{...sandbox,businessId:'elsewhere'}])
        assert.throws(()=>restarted.beginBusinessMonitoringRead(tester,scope),/business_not_found/);
    }finally{restarted.close();}
  }
});

test('E045 P1-02 audit failures roll back grants, session exchange and scoped configuration',t=>{
  const {store,sql,upstream}=fixture(t);
  const block=()=>sql.exec("CREATE TRIGGER no_audit BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'audit unavailable'); END");
  const release=()=>sql.exec('DROP TRIGGER no_audit');
  block();
  assert.throws(()=>store.enroll(base),/audit unavailable/);
  assert.equal(sql.prepare('SELECT count(*) n FROM users').get().n,0);
  release();
  store.enroll(base);
  const claims=store.issue(subject,upstream);
  block();
  assert.throws(()=>store.redeem(claims),/audit unavailable/);
  assert.equal(sql.prepare('SELECT count(*) n FROM sessions').get().n,0);
  release();
  const {token}=store.redeem(claims);
  const {spec}=workspace();
  block();
  assert.throws(()=>store.beginWorkspaceBinding(spec),/audit unavailable/);
  assert.equal(sql.prepare('SELECT count(*) n FROM workspace_bindings').get().n,0);
  assert.throws(()=>store.beginBusinessMonitoringRead(token,prod),/audit unavailable/);
  assert.throws(()=>store.revoke(subject,prod),/audit unavailable/);
  release();
  assert.equal(store.pendingRevocations().length,0);
  assert.equal(store.beginBusinessMonitoringRead(token,prod).business.id,prod.businessId);
  const audit=JSON.stringify(sql.prepare('SELECT * FROM audit').all());
  for(const secret of [token,claims.jti,upstream])assert(!audit.includes(secret));
});

test('E045 P1-02 duplicate workspace jobs are idempotent and revocation wins over cached reads and pending tickets',t=>{
  const {store,sql,upstream,path}=fixture(t);
  store.enroll(base);
  const {spec,proof}=workspace();
  const {token}=store.redeem(store.issue(subject,upstream));
  const pending=store.issue(subject,upstream);
  const job=store.beginWorkspaceBinding(spec);
  store.finishWorkspaceBinding(job,proof,upstream);
  const ready=store.beginWorkspaceBinding(spec);
  assert.equal(ready.state,'ready');
  store.finishWorkspaceBinding(ready,proof,upstream);
  assert.equal(sql.prepare("SELECT count(*) n FROM audit WHERE action='workspace.binding.ready'").get().n,1);
  assert.throws(()=>store.beginWorkspaceBinding({...spec,...sandbox}),/binding_conflict/);
  const read=store.beginBusinessMonitoringRead(token,prod);
  const args=[token,spec.workspaceId,upstream];
  const fence=store.beginWorkspaceRead(...args);
  assert.equal(store.finishWorkspaceRead(...args,fence,proof).business.environment,'production');
  const writer=new IdentityStore(path);
  try{assert.equal(writer.revoke(subject,prod).monitoring,'applied');}
  finally{writer.close();}
  assert.throws(()=>store.finishBusinessMonitoringRead(token,read));
  assert.throws(()=>store.finishWorkspaceRead(...args,fence,proof));
  assert.throws(()=>store.finishMonitoringRead(...args,fence,proof));
  assert.throws(()=>store.finishWorkspaceBinding(job,proof,upstream));
  assert.throws(()=>store.redeem(pending));
  assert.deepEqual(store.listWorkspaces(token),[]);
  assert.equal(store.beginBusinessMonitoringRead(token,sandbox).business.environment,'test');
});
