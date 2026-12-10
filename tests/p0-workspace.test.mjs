import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { IdentityStore } from '../p0/identity/store.mjs';
import { configureWorkspace, readWorkspace } from '../p0/identity/workspace.mjs';
const credential = (subject='alice',byte=7) => subject+':'+Buffer.alloc(32,byte).toString('base64');
function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'mily-workspace-')), path=join(dir,'identity.sqlite'); let store=new IdentityStore(path);
  store.enroll({subjects:['alice','bob'],businesses:[{id:'alpha',environment:'test',name:'Synthetic test'},{id:'alpha',environment:'prod',name:'Synthetic prod'}],
    grants:['alice','bob'].map(subject=>({subject,businessId:'alpha',environment:'test'}))});
  const raw=new DatabaseSync(path), spec={requestId:randomUUID(),workspaceId:'workspace_1',subject:'alice',businessId:'alpha',environment:'test'};
  const proof={subject:'alice',workspaceId:spec.workspaceId,title:'Synthetic workspace'};
  const token=store.redeem(store.issue('alice',credential())).token;
  t.after(()=>{raw.close();store.close();rmSync(dir,{recursive:true,force:true})});
  return {get store(){return store},raw,path,spec,proof,token,async bind(){return configureWorkspace(store,async()=>proof,spec,credential())},restart(){store.close();store=new IdentityStore(path)}};
}
const fault=(raw,action)=>raw.exec(`CREATE TRIGGER fail_audit BEFORE INSERT ON audit WHEN NEW.action='${action}' BEGIN SELECT RAISE(ABORT,'audit unavailable'); END`);

test('workspace: ownership proof does not grant business access; list and reads use immutable server scope',async t=>{
 const c=setup(t);await c.bind();
 assert.equal(c.store.listWorkspaces(c.token).length,1);
 const data=await readWorkspace(c.store,async()=>c.proof,c.token,c.spec.workspaceId,credential());
 assert.deepEqual({...data.business},{id:'alpha',environment:'test',name:'Synthetic test'});
 await assert.rejects(configureWorkspace(c.store,async()=>c.proof,{...c.spec,requestId:randomUUID(),workspaceId:'other',environment:'prod'},credential()),/workspace_not_available/);
 const records=JSON.stringify(c.raw.prepare('SELECT * FROM workspace_bindings').all());assert.ok(!records.includes(credential()));assert.ok(!records.includes(c.proof.title));
});

test('workspace: provisioning is hidden; original retry is idempotent and cannot rebind business or owner',async t=>{
 const c=setup(t),job=c.store.beginWorkspaceBinding(c.spec);
 assert.deepEqual(c.store.listWorkspaces(c.token),[]);
 assert.throws(()=>c.store.beginWorkspaceRead(c.token,c.spec.workspaceId,credential()),/workspace_not_available/);
 for(const patch of [{requestId:randomUUID()},{environment:'prod'},{subject:'bob'}])assert.throws(()=>c.store.beginWorkspaceBinding({...c.spec,...patch}),/binding_conflict/);
 c.store.finishWorkspaceBinding(job,c.proof,credential());await c.bind();
 assert.equal(c.raw.prepare('SELECT count(*) n FROM workspace_bindings').get().n,1);
 assert.throws(()=>c.store.beginWorkspaceBinding({...c.spec,role:'admin'}),/invalid_binding/);
});

test('workspace: failed verification persists and retries after restart; stale completion cannot override retirement',async t=>{
 const c=setup(t);await assert.rejects(configureWorkspace(c.store,async()=>{throw new Error('offline')},c.spec,credential()),/offline/);c.restart();
 assert.equal(c.raw.prepare('SELECT state FROM workspace_bindings').get().state,'failed');
 const old=c.store.beginWorkspaceBinding(c.spec);c.store.failWorkspaceBinding(old);const fresh=c.store.beginWorkspaceBinding(c.spec);
 assert.throws(()=>c.store.finishWorkspaceBinding(old,c.proof,credential()),/binding_changed/);
 c.store.retireWorkspace(c.spec.workspaceId);assert.throws(()=>c.store.finishWorkspaceBinding(fresh,c.proof,credential()),/binding_changed/);
 assert.throws(()=>c.store.beginWorkspaceBinding(c.spec),/binding_conflict/);assert.deepEqual(c.store.listWorkspaces(c.token),[]);
});

test('workspace: same-account replacement credential, another account and wrong Workspace proof are refused',async t=>{
 const c=setup(t);await c.bind();const bob=c.store.redeem(c.store.issue('bob',credential('bob'))).token;
 assert.throws(()=>c.store.beginWorkspaceRead(c.token,c.spec.workspaceId,credential('alice',8)),/workspace_credential_mismatch/);
 assert.throws(()=>c.store.beginWorkspaceRead(bob,c.spec.workspaceId,credential('bob')),/workspace_not_available/);
 assert.deepEqual(c.store.listWorkspaces(bob),[]);
 await assert.rejects(readWorkspace(c.store,async()=>({...c.proof,workspaceId:'wrong'}),c.token,c.spec.workspaceId,credential()),/workspace_proof_invalid/);
 assert.ok(c.raw.prepare("SELECT count(*) n FROM audit WHERE action='workspace.read.denied'").get().n>=3);
});

test('workspace: grant withdrawal during verification refuses data and hides binding even after fresh login',async t=>{
 const c=setup(t);await c.bind();
 await assert.rejects(readWorkspace(c.store,async()=>{c.store.revoke('alice',{businessId:'alpha',environment:'test'});return c.proof},c.token,c.spec.workspaceId,credential()),/upstream_revocation_pending|workspace_not_available/);
 const [job]=c.store.pendingRevocations();c.store.confirmRevocation(job,{sub:job.subject,jti:job.commandId,revision:job.revision,operation:job.operation,status:'applied'});
 const fresh=c.store.redeem(c.store.issue('alice',credential('alice',8))).token;
 assert.deepEqual(c.store.listWorkspaces(fresh),[]);
 assert.throws(()=>c.store.beginWorkspaceRead(fresh,c.spec.workspaceId,credential('alice',8)),/workspace_not_available/);
});

test('workspace: linked logout or retirement during RPC cannot release previously read metadata',async t=>{
 const c=setup(t);await c.bind();
 await assert.rejects(readWorkspace(c.store,async()=>{c.store.retireWorkspace(c.spec.workspaceId);return c.proof},c.token,c.spec.workspaceId,credential()),/workspace_not_available/);
 const d=setup(t);await d.bind();
 await assert.rejects(readWorkspace(d.store,async()=>{d.store.beginCredentialLogout(credential());return d.proof},d.token,d.spec.workspaceId,credential()),/invalid_session/);
});

test('workspace: audit failures roll back binding changes and refuse metadata release',async t=>{
 const c=setup(t);fault(c.raw,'workspace.binding.begin');await assert.rejects(c.bind(),/audit unavailable/);
 assert.equal(c.raw.prepare('SELECT count(*) n FROM workspace_bindings').get().n,0);c.raw.exec('DROP TRIGGER fail_audit');
 fault(c.raw,'workspace.binding.ready');await assert.rejects(c.bind(),/audit unavailable/);
 assert.equal(c.raw.prepare('SELECT state FROM workspace_bindings').get().state,'failed');c.raw.exec('DROP TRIGGER fail_audit');await c.bind();
 fault(c.raw,'workspace.read');await assert.rejects(readWorkspace(c.store,async()=>c.proof,c.token,c.spec.workspaceId,credential()),/audit unavailable/);c.raw.exec('DROP TRIGGER fail_audit');
 fault(c.raw,'workspace.binding.retire');assert.throws(()=>c.store.retireWorkspace(c.spec.workspaceId),/audit unavailable/);assert.equal(c.store.listWorkspaces(c.token).length,1);
});

test('workspace: provisioning rejects stale identity results after logout or account revocation',async t=>{
 const c=setup(t),job=c.store.beginWorkspaceBinding(c.spec);c.store.beginCredentialLogout(credential());
 assert.throws(()=>c.store.finishWorkspaceBinding(job,c.proof,credential()),/upstream_session_ended/);
 const d=setup(t),old=d.store.beginWorkspaceBinding(d.spec);d.store.logoutAll(d.token,randomUUID(),d.store.describeSession(d.token).sessionRef);
 const [revoke]=d.store.pendingRevocations();d.store.confirmRevocation(revoke,{sub:revoke.subject,jti:revoke.commandId,revision:revoke.revision,operation:revoke.operation,status:'applied'});
 assert.throws(()=>d.store.finishWorkspaceBinding(old,d.proof,credential()),/binding_changed/);
});

test('workspace: v4 to v5 preserves valid sessions and pending logout; migration failure rolls back',async t=>{
 const c=setup(t);c.raw.exec('DROP TABLE workspace_bindings; PRAGMA user_version=4;');fault(c.raw,'schema.v5.workspace-bindings');
 assert.throws(()=>new IdentityStore(c.path),/audit unavailable/);assert.equal(c.raw.prepare('PRAGMA user_version').get().user_version,4);
 assert.equal(c.raw.prepare("SELECT count(*) n FROM sqlite_master WHERE name='workspace_bindings'").get().n,0);
 c.raw.exec('DROP TRIGGER fail_audit');c.restart();assert.equal(c.store.describeSession(c.token).subject,'alice');
 const id=randomUUID();c.store.logoutAll(c.token,id,c.store.describeSession(c.token).sessionRef);
 c.raw.exec('DROP TABLE workspace_bindings; PRAGMA user_version=4;');c.restart();
 assert.deepEqual(c.store.logoutAllStatus(c.token,id),{status:'pending'});assert.equal(c.store.pendingRevocations().length,1);
});
