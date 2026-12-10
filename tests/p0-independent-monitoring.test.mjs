import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {IdentityStore} from '../p0/identity/store.mjs';
import {MonitoringStore} from '../p0/identity/monitoring-store.mjs';
import {readBusinessMonitoring} from '../p0/identity/monitoring.mjs';
const scope={businessId:'alpha',environment:'test'};
function setup(t){
 const dir=mkdtempSync(join(tmpdir(),'mily-independent-'));let now=1000;
 const store=new IdentityStore(join(dir,'identity.sqlite'),()=>now),repo=new MonitoringStore(join(dir,'monitoring.sqlite')),raw=new DatabaseSync(join(dir,'identity.sqlite'));
 store.enroll({subjects:['alice','bob'],businesses:[{id:'alpha',environment:'test',name:'Synthetic'},{id:'alpha',environment:'prod',name:'Private'}],grants:[{subject:'alice',...scope}]});
 const credential='alice:'+Buffer.alloc(32,7).toString('base64'),token=store.redeem(store.issue('alice',credential)).token;
 t.after(()=>{repo.close();raw.close();store.close();rmSync(dir,{recursive:true,force:true})});
 return {store,repo,raw,token,credential,advance(){now+=28800},read:(reader=repo,requested=scope)=>readBusinessMonitoring(store,reader,token,requested,()=>1000000)};
}
test('independent monitoring: no Workspace binding or upstream credential required, empty reads are audited',async t=>{
 const c=setup(t);const value=await c.read();assert.equal(value.health,'unknown');assert.equal(value.dataMode,'synthetic');assert.deepEqual(value.scope,scope);
 assert.equal(c.raw.prepare('SELECT count(*) n FROM workspace_bindings').get().n,0);
 assert.equal(c.raw.prepare("SELECT count(*) n FROM audit WHERE action='monitoring.business.read'").get().n,1);
});
test('independent monitoring: unauthorized business, environment and unknown target never reach repository',async t=>{
 const c=setup(t);let reads=0;
 for(const requested of [{...scope,environment:'prod'},{...scope,businessId:'missing'}])await assert.rejects(c.read({read(){reads++}},requested),/business_not_found/);
 assert.equal(reads,0);await assert.rejects(c.read(undefined,{...scope,role:'admin'}),/invalid_monitor_scope/);
});
test('independent monitoring: revocation, logout, disable and expiry during read prevent release',async t=>{
 for(const change of [c=>c.store.revoke('alice',scope),c=>c.store.logout(c.token),c=>c.store.revoke('alice'),c=>c.advance(),c=>c.store.beginCredentialLogout(c.credential)]){
  const c=setup(t);await assert.rejects(c.read({async read(s){change(c);return {scope:s,secret:'must-not-release'}}}),/business_not_found|invalid_session/);
  assert.equal(c.raw.prepare("SELECT count(*) n FROM audit WHERE action='monitoring.business.read'").get().n,0);
 }
});
test('independent monitoring: revision fence prevents revoke/regrant race with the same surviving session',async t=>{
 const c=setup(t);
 await assert.rejects(c.read({async read(s){c.store.revoke('alice',scope);c.raw.prepare('INSERT INTO grants VALUES(?,?,?)').run('alice',scope.businessId,scope.environment);return {scope:s}}}),/authorization_changed/);
});
test('independent monitoring: both authorization audits fail closed; repository errors never yield cached success',async t=>{
 const c=setup(t);let reads=0;
 for(const action of ['monitoring.business.begin','monitoring.business.read']){
  c.raw.exec(`CREATE TRIGGER broken BEFORE INSERT ON audit WHEN NEW.action='${action}' BEGIN SELECT RAISE(ABORT,'audit unavailable'); END`);
  await assert.rejects(c.read({read(s){reads++;return c.repo.read(s,1000000)}}),/audit unavailable/);c.raw.exec('DROP TRIGGER broken');
 }
 assert.equal(reads,1);await assert.rejects(c.read({read(){throw new Error('repository unavailable')}}),/repository unavailable/);
});
test('independent monitoring: trusted repository still cannot return another business scope',async t=>{
 const c=setup(t);await assert.rejects(c.read({read(){return {scope:{...scope,environment:'prod'}}}}),/monitor_scope_mismatch/);
 const text=JSON.stringify(c.raw.prepare('SELECT * FROM audit').all());assert.ok(!text.includes(c.token));assert.ok(!text.includes(c.credential));
});
test('independent monitoring: stale monitor sessions cannot be replaced by another account in the completion fence',t=>{
 const c=setup(t);const fence=c.store.beginBusinessMonitoringRead(c.token,scope);
 const cred='bob:'+Buffer.alloc(32,8).toString('base64'),bob=c.store.redeem(c.store.issue('bob',cred)).token;
 c.raw.prepare('INSERT INTO grants VALUES(?,?,?)').run('bob',scope.businessId,scope.environment);
 assert.throws(()=>c.store.finishBusinessMonitoringRead(bob,fence),/authorization_changed/);
});
