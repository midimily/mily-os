import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {MonitoringStore} from '../p0/identity/monitoring-store.mjs';
import {IdentityStore} from '../p0/identity/store.mjs';
import {configureWorkspace} from '../p0/identity/workspace.mjs';
import {readWorkspaceMonitoring} from '../p0/identity/monitoring.mjs';
const scope={businessId:'alpha',environment:'test'};
const check={id:'ready',required:true,critical:true,applicable:true,ttlMs:1000};
const sample={checkId:'ready',observedAt:1000,receivedAt:1000,quality:'valid',outcome:'pass',evidenceId:'sample-1'};
function setup(t){
 const dir=mkdtempSync(join(tmpdir(),'mily-monitoring-')),path=join(dir,'monitoring.sqlite');let repo=new MonitoringStore(path);
 const store=new IdentityStore(join(dir,'identity.sqlite')),raw=new DatabaseSync(join(dir,'identity.sqlite'));
 const credential='alice:'+Buffer.alloc(32,7).toString('base64');
 store.enroll({subjects:['alice'],businesses:[{id:'alpha',environment:'test',name:'Synthetic'}],grants:[{subject:'alice',...scope}]});
 const token=store.redeem(store.issue('alice',credential)).token,proof={subject:'alice',workspaceId:'workspace-1',title:'Synthetic'};
 const spec={requestId:randomUUID(),workspaceId:proof.workspaceId,subject:'alice',...scope};
 t.after(()=>{repo.close();raw.close();store.close();rmSync(dir,{recursive:true,force:true})});
 return {get repo(){return repo},store,raw,path,token,credential,proof,bind:()=>configureWorkspace(store,async()=>proof,spec,credential),restart(){repo.close();repo=new MonitoringStore(path)},
 read:(verify=async()=>proof,reader=repo)=>readWorkspaceMonitoring(store,verify,reader,token,proof.workspaceId,credential,()=>1500)};
}
test('monitor snapshot: zero coverage, missing, expired and invalid signals cannot be healthy',t=>{
 const c=setup(t);assert.equal(c.repo.read(scope,1500).health,'unknown');c.repo.configure(scope,[check]);
 assert.equal(c.repo.read(scope,1500).checks[0].reason,'missing');c.repo.record(scope,sample);
 assert.equal(c.repo.read(scope,1999).health,'healthy');assert.equal(c.repo.read(scope,2000).checks[0].reason,'expired');
 c.repo.record(scope,{...sample,observedAt:1001,quality:'invalid'});assert.equal(c.repo.read(scope,1500).health,'unknown');
 c.repo.record(scope,{...sample,observedAt:1002,quality:'clock_skew'});assert.equal(c.repo.read(scope,1500).checks[0].reason,'clock_skew');
});
test('monitor snapshot: business/environment scoped storage persists, critical failure cannot be hidden',t=>{
 const c=setup(t);c.repo.configure(scope,[check,{...check,id:'other',critical:false}]);c.repo.record(scope,{...sample,outcome:'fail'});
 c.repo.record(scope,{...sample,checkId:'other'});c.repo.configure({...scope,environment:'prod'},[check]);
 c.repo.record({...scope,environment:'prod'},sample);c.restart();assert.equal(c.repo.read(scope,1500).health,'unavailable');
 assert.equal(c.repo.read({...scope,environment:'prod'},1500).health,'healthy');assert.equal(c.repo.read({businessId:'beta',environment:'test'},1500).health,'unknown');
});
test('monitor snapshot: duplicates do not renew TTL, older results cannot replace latest and conflicts fail',t=>{
 const c=setup(t);c.repo.configure(scope,[check]);c.repo.record(scope,sample);
 assert.equal(c.repo.record(scope,{...sample,receivedAt:1900}).status,'duplicate');assert.equal(c.repo.read(scope,2000).health,'unknown');
 assert.equal(c.repo.record(scope,{...sample,observedAt:999,outcome:'fail'}).status,'older');
 assert.throws(()=>c.repo.record(scope,{...sample,outcome:'fail'}),/observation_conflict/);
});
test('monitor snapshot: strict operator schema and atomic reconfiguration preserve failure boundaries',t=>{
 const c=setup(t);c.repo.configure(scope,[check]);c.repo.record(scope,sample);
 for(const checks of [[check,check],[{...check,ttlMs:0}],[{...check,query:'SELECT 1'}]])assert.throws(()=>c.repo.configure(scope,checks),/invalid_expected_checks/);
 assert.equal(c.repo.read(scope,1500).health,'healthy');
 assert.throws(()=>c.repo.record(scope,{...sample,businessId:'beta'}),/invalid_observation/);
 assert.throws(()=>c.repo.record({...scope,environment:'prod'},sample),/check_not_configured/);
 c.repo.configure(scope,[{...check,critical:false}]);assert.equal(c.repo.read(scope,1500).health,'unknown');
});
test('monitor snapshot: authorization derives scope from server binding and rechecks even empty results',async t=>{
 const c=setup(t);await c.bind();let called=0;
 const data=await c.read(undefined,{read(s){called++;assert.deepEqual(s,scope);assert.ok(Object.isFrozen(s));return c.repo.read(s,1500)}});
 assert.equal(data.health,'unknown');assert.equal(data.dataMode,'synthetic');assert.equal(called,1);
 assert.equal(c.raw.prepare("SELECT count(*) n FROM audit WHERE action='monitoring.read'").get().n,1);
});
test('monitor snapshot: revoked session, business grant or retired Workspace during query releases no data',async t=>{
 for(const mutation of [c=>c.store.logout(c.token),c=>c.store.revoke('alice',scope),c=>c.store.retireWorkspace(c.proof.workspaceId)]){
  const c=setup(t);await c.bind();await assert.rejects(c.read(undefined,{async read(){mutation(c);return {privateResult:'must-not-release'}}}),/invalid_session|workspace_not_available|upstream_revocation_pending/);
  assert.equal(c.raw.prepare("SELECT count(*) n FROM audit WHERE action='monitoring.read'").get().n,0);
 }
});
test('monitor snapshot: upstream refusal prevents repository access and audit failure prevents release',async t=>{
 const c=setup(t);await c.bind();let calls=0;
 await assert.rejects(c.read(async()=>{throw new Error('upstream offline')},{read(){calls++}}),/upstream offline/);assert.equal(calls,0);
 c.raw.exec("CREATE TRIGGER fail_monitor_audit BEFORE INSERT ON audit WHEN NEW.action='monitoring.read' BEGIN SELECT RAISE(ABORT,'audit unavailable'); END");
 await assert.rejects(c.read(),/audit unavailable/);
 const records=JSON.stringify(c.raw.prepare('SELECT * FROM audit').all());assert.ok(!records.includes(c.token));assert.ok(!records.includes(c.credential));
});
test('monitor snapshot: unsupported schema is refused without overwriting version',t=>{
 const c=setup(t),raw=new DatabaseSync(c.path);raw.exec('PRAGMA user_version=99');
 assert.throws(()=>new MonitoringStore(c.path),/unsupported_monitor_schema/);assert.equal(raw.prepare('PRAGMA user_version').get().user_version,99);raw.close();
});
