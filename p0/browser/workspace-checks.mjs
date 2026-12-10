import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile,rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { MonitoringStore } from '../identity/monitoring-store.mjs';
import { IdentityStore } from '../identity/store.mjs';
const execute=promisify(execFile);
const local=fn=>{const store=new IdentityStore('identity.sqlite');try{return fn(store)}finally{store.close()}};
const sql=fn=>{const db=new DatabaseSync('identity.sqlite');try{return fn(db)}finally{db.close()}};

export async function workspaceChecks(ctx,{raw,login,workshopLogin,launch}) {
  let credential=await workshopLogin(),cookie=await login(credential);
  const spec=(id,subject='alice')=>({requestId:randomUUID(),workspaceId:id,subject,businessId:'synthetic',environment:'test'});
  const bind=async (config,token,expected=0)=>{
    await writeFile('workspace-spec.json',JSON.stringify(config),{mode:0o600});
    await writeFile('workspace-credential.txt',token,{mode:0o600});
    try {
      const result=await execute(process.execPath,['bind-workspace.mjs','bind','workspace-spec.json','workspace-credential.txt'],{timeout:8000});
      assert.equal(expected,0);assert.equal(JSON.parse(result.stdout).state,'ready');
    } catch(error) {if(expected===0)throw error;assert.equal(error.code,expected);assert.match(error.stderr,/workspace_configuration_failed/)}
    finally {await rm('workspace-credential.txt',{force:true})}
  };
  const read=(id=ctx.workspaceId,token=cookie,source=credential)=>raw('/monitor/api/workspaces/'+id,{token,headers:{authorization:'Bearer '+source}});
  const main=spec(ctx.workspaceId);
  await ctx.test('workspace-local-provisioning-verifies-real-owner-and-returns-server-bound-business',async()=>{
    assert.deepEqual(JSON.parse((await raw('/monitor/api/workspaces',{token:cookie})).text),{workspaces:[]});
    await bind(main,credential);await bind(main,credential);
    const result=await read();assert.equal(result.status,200);
    assert.deepEqual(JSON.parse(result.text),{workspace:{id:ctx.workspaceId,title:'P0 private workspace'},business:{id:'synthetic',environment:'test',name:'P0 synthetic business'}});
    assert.equal(result.headers['cache-control'],'no-store');assert.equal(result.headers['set-cookie'],undefined);
  });
  await ctx.test('workspace-cookie-credential-other-owner-and-client-scope-cannot-widen-binding',async()=>{
    assert.equal((await read(ctx.workspaceId,cookie,await workshopLogin())).status,401);
    const bob=await ctx.otherCredential(),bobCookie=await login(bob);
    assert.equal((await read(ctx.workspaceId,bobCookie,bob)).status,404);
    assert.equal((await raw('/monitor/api/workspaces/'+ctx.workspaceId,{token:cookie})).status,401);
    assert.equal((await read('missing')).status,404);
    assert.equal((await raw('/monitor/api/workspaces/'+ctx.workspaceId+'?environment=prod',{token:cookie,headers:{authorization:'Bearer '+credential}})).status,400);
    assert.equal((await raw('/monitor/api/workspaces/'+ctx.workspaceId,{token:cookie,headers:{authorization:'Bearer '+credential,'sec-fetch-site':'cross-site'}})).status,403);
    assert.equal((await raw('/monitor/api/workspaces/'+ctx.workspaceId,{method:'POST',token:cookie,headers:{authorization:'Bearer '+credential}})).status,400);
    assert.equal((await raw('/monitor/api/workspaces',{token:cookie,headers:{authorization:'Bearer '+credential}})).status,400);
    const foreign=ctx.keep(await ctx.open().authenticate(credential).newWorkspace());const id=(await foreign.getMetadata()).id;
    await bind(spec(id,'bob'),bob,1);assert.equal(local(store=>store.listWorkspaces(bobCookie)).length,0);
    const result=sql(db=>db.prepare('SELECT state FROM workspace_bindings WHERE workspace_id=?').get(id));assert.equal(result.state,'failed');
    assert.equal((await read()).status,200);
  });
  await ctx.test('workspace-outage-keeps-general-monitor-independent-and-failed-provision-retries-after-restart',async()=>{
    const workspace=ctx.keep(await ctx.open().authenticate(credential).newWorkspace()),id=(await workspace.getMetadata()).id,config=spec(id);
    await workspace.setTitle('P0 retry binding');
    await ctx.stopWorkshop();
    assert.equal((await read()).status,503);assert.equal((await raw('/monitor/api/businesses',{token:cookie})).status,200);
    await bind(config,credential,1);assert.equal(sql(db=>db.prepare('SELECT state FROM workspace_bindings WHERE workspace_id=?').get(id)).state,'failed');
    await ctx.restart();await ctx.refreshMonitor();await launch();
    assert.equal((await read()).status,200);await bind(config,credential);
    assert.equal((await read(id)).status,200);
    await bind({...config,environment:'prod'},credential,1);local(store=>store.retireWorkspace(id));
    assert.equal((await read(id)).status,404);await bind(config,credential,1);
  });
  await ctx.test('workspace-real-audit-failures-refuse-binding-and-data-without-storing-credentials',async()=>{
    const workspace=ctx.keep(await ctx.open().authenticate(credential).newWorkspace()),id=(await workspace.getMetadata()).id,config=spec(id);
    const fault=action=>sql(db=>db.exec(`CREATE TRIGGER workspace_audit_failure BEFORE INSERT ON audit WHEN NEW.action='${action}' BEGIN SELECT RAISE(ABORT,'audit unavailable'); END`));
    const clear=()=>sql(db=>db.exec('DROP TRIGGER workspace_audit_failure'));
    try {
      fault('workspace.binding.ready');await bind(config,credential,1);clear();
      assert.equal(sql(db=>db.prepare('SELECT state FROM workspace_bindings WHERE workspace_id=?').get(id)).state,'failed');
      await bind(config,credential);fault('workspace.read');assert.equal((await read(id)).status,503);clear();
      assert.equal((await read(id)).status,200);local(store=>store.retireWorkspace(id));
      const evidence=sql(db=>JSON.stringify({bindings:db.prepare('SELECT * FROM workspace_bindings').all(),audit:db.prepare("SELECT * FROM audit WHERE action LIKE 'workspace.%'").all()}));
      assert.ok(!evidence.includes(credential));assert.ok(!evidence.includes(cookie));
    } finally {sql(db=>db.exec('DROP TRIGGER IF EXISTS workspace_audit_failure'))}
  });
  const snapshot=(id=ctx.workspaceId,token=cookie,source=credential,suffix='')=>raw('/monitor/api/workspaces/'+id+'/monitoring'+suffix,{token,headers:{authorization:'Bearer '+source}});
  const samples=fn=>{const repo=new MonitoringStore('monitoring.sqlite');try{return fn(repo)}finally{repo.close()}};
  const scope={businessId:'synthetic',environment:'test'};
  const check={id:'service-ready',required:true,critical:true,applicable:true,ttlMs:60000};
  await ctx.test('monitoring-empty-and-expired-snapshots-stay-unknown-with-explicit-synthetic-label',async()=>{
    let r=await snapshot();assert.equal(r.status,200);assert.equal(JSON.parse(r.text).health,'unknown');
    assert.equal(JSON.parse(r.text).dataMode,'synthetic');assert.equal(r.headers['cache-control'],'no-store');
    samples(repo=>{repo.configure(scope,[check]);repo.record(scope,{checkId:check.id,observedAt:1,receivedAt:1,quality:'valid',outcome:'pass',evidenceId:'synthetic-expired'})});
    r=await snapshot();assert.equal(r.status,200);assert.equal(JSON.parse(r.text).checks[0].reason,'expired');
  });
  await ctx.test('monitoring-real-persistent-scope-cannot-be-overridden-by-query-or-another-user',async()=>{
    const now=Date.now();samples(repo=>{repo.record(scope,{checkId:check.id,observedAt:now,receivedAt:now,quality:'valid',outcome:'fail',evidenceId:'synthetic-failure'});
      repo.configure({...scope,environment:'prod'},[check]);repo.record({...scope,environment:'prod'},{checkId:check.id,observedAt:now,receivedAt:now,quality:'valid',outcome:'pass',evidenceId:'foreign-canary'})});
    const r=await snapshot();assert.equal(r.status,200);assert.equal(JSON.parse(r.text).health,'unavailable');assert.ok(!r.text.includes('foreign-canary'));
    assert.deepEqual(JSON.parse(r.text).scope,scope);
    const bob=await ctx.otherCredential(),bobCookie=await login(bob);
    assert.equal((await snapshot(ctx.workspaceId,bobCookie,bob)).status,404);
    assert.equal((await snapshot(ctx.workspaceId,cookie,credential,'?environment=prod')).status,400);
    assert.equal((await snapshot(ctx.workspaceId,cookie,await workshopLogin())).status,401);
    await ctx.refreshMonitor();await launch();assert.equal(JSON.parse((await snapshot()).text).health,'unavailable');
  });
  await ctx.test('monitoring-real-audit-failure-refuses-data-and-workshop-outage-does-not-fabricate-health',async()=>{
    sql(db=>db.exec("CREATE TRIGGER monitoring_audit_failure BEFORE INSERT ON audit WHEN NEW.action='monitoring.read' BEGIN SELECT RAISE(ABORT,'audit unavailable'); END"));
    try{const r=await snapshot();assert.equal(r.status,503);assert.ok(!r.text.includes('synthetic-failure'))}
    finally{sql(db=>db.exec('DROP TRIGGER monitoring_audit_failure'))}
    await ctx.stopWorkshop();assert.equal((await snapshot()).status,503);assert.equal((await raw('/monitor/api/businesses',{token:cookie})).status,200);
    await ctx.restart();await ctx.refreshMonitor();await launch();assert.equal((await snapshot()).status,200);
  });
  await ctx.test('monitoring-retired-workspace-and-unknown-workspace-release-no-samples',async()=>{
    const workspace=ctx.keep(await ctx.open().authenticate(credential).newWorkspace()),id=(await workspace.getMetadata()).id;
    await bind(spec(id),credential);assert.equal((await snapshot(id)).status,200);local(store=>store.retireWorkspace(id));
    assert.equal((await snapshot(id)).status,404);assert.equal((await snapshot('missing')).status,404);
    ctx.report.monitoringRead={serverScope:true,syntheticOnly:true,persistedAcrossRestart:true,criticalFailure:'unavailable',expired:'unknown',auditFailureRefused:true};
  });
  await ctx.test('workspace-grant-revocation-and-real-relogin-cannot-recover-business-access',async()=>{
    const bob=await ctx.otherCredential(),bobCookie=await login(bob),workspace=ctx.keep(await ctx.open().authenticate(bob).newWorkspace());
    const id=(await workspace.getMetadata()).id;await bind(spec(id,'bob'),bob);assert.equal((await read(id,bobCookie,bob)).status,200);assert.equal((await snapshot(id,bobCookie,bob)).status,200);
    local(store=>store.revoke('bob',{businessId:'synthetic',environment:'test'}));
    assert.ok([401,403,404].includes((await read(id,bobCookie,bob)).status));
    for(let n=0;n<100 && sql(db=>db.prepare("SELECT sync_pending FROM users WHERE subject='bob'").get().sync_pending);n++)await new Promise(resolve=>setTimeout(resolve,100));
    assert.equal(sql(db=>db.prepare("SELECT sync_pending FROM users WHERE subject='bob'").get().sync_pending),0);
    const fresh=await ctx.otherCredential(),freshCookie=await login(fresh);
    assert.deepEqual(JSON.parse((await raw('/monitor/api/workspaces',{token:freshCookie})).text),{workspaces:[]});
    assert.equal((await read(id,freshCookie,fresh)).status,404);assert.equal((await snapshot(id,freshCookie,fresh)).status,404);assert.equal((await read()).status,200);
    ctx.report.workspaceBinding={scope:{businessId:'synthetic',environment:'test'},ownerVerified:true,grantRecheckedAfterRelogin:true,credentialFindings:0};
  });
}
