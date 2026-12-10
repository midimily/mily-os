import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {IdentityStore} from '../identity/store.mjs';
import {MonitoringStore} from '../identity/monitoring-store.mjs';
const sql=fn=>{const db=new DatabaseSync('identity.sqlite');try{return fn(db)}finally{db.close()}};
const local=fn=>{const store=new IdentityStore('identity.sqlite');try{return fn(store)}finally{store.close()}};
export const samples=fn=>{const repo=new MonitoringStore('monitoring.sqlite');try{return fn(repo)}finally{repo.close()}};
export const scope={businessId:'synthetic',environment:'test'};
export function seedSnapshot(ttlMs=60000,outcome='pass'){
 const now=Date.now();samples(repo=>{repo.configure(scope,[{id:'service-ready',required:true,critical:true,applicable:true,ttlMs}]);
 repo.record(scope,{checkId:'service-ready',observedAt:now,receivedAt:now,quality:'valid',outcome,evidenceId:'synthetic-independent'})});
}
export async function independentChecks(ctx,{raw,login,workshopLogin,launch}){
 let credential=await workshopLogin(),cookie=await login(credential);
 const path='/monitor/api/businesses/synthetic/test/monitoring';
 const read=(target=path,token=cookie,headers={})=>raw(target,{token,headers});
 await ctx.test('independent-monitoring-uses-cookie-and-current-business-grants-without-workshop-credential',async()=>{
  seedSnapshot();const r=await read();assert.equal(r.status,200);const body=JSON.parse(r.text);
  assert.equal(body.health,'healthy');assert.equal(body.dataMode,'synthetic');assert.deepEqual(body.scope,scope);
  assert.equal(r.headers['cache-control'],'no-store');assert.ok(!r.text.includes('foreign-canary'));
  for(const target of [path.replace('/test/','/prod/'),path.replace('/synthetic/','/unknown/')])assert.equal((await read(target)).status,404);
  assert.equal((await read(path,null)).status,401);assert.equal((await read(path,cookie,{authorization:'Bearer '+credential})).status,400);
  assert.equal((await read(path+'?environment=prod')).status,400);
  assert.equal((await read(path,cookie,{'sec-fetch-site':'cross-site'})).status,403);
  assert.equal((await raw(path,{method:'POST',token:cookie})).status,404);
 });
 await ctx.test('independent-monitoring-empty-expired-and-failed-audit-never-release-fresh-success',async()=>{
  samples(repo=>repo.configure(scope,[]));assert.equal(JSON.parse((await read()).text).health,'unknown');
  samples(repo=>{repo.configure(scope,[{id:'service-ready',required:true,critical:true,applicable:true,ttlMs:1000}]);repo.record(scope,{checkId:'service-ready',observedAt:1,receivedAt:1,quality:'valid',outcome:'pass',evidenceId:'old'})});
  assert.equal(JSON.parse((await read()).text).checks[0].reason,'expired');seedSnapshot();
  sql(db=>db.exec("CREATE TRIGGER failed_independent_audit BEFORE INSERT ON audit WHEN NEW.action='monitoring.business.read' BEGIN SELECT RAISE(ABORT,'audit unavailable'); END"));
  try{const r=await read();assert.equal(r.status,503);assert.ok(!r.text.includes('synthetic-independent'))}finally{sql(db=>db.exec('DROP TRIGGER failed_independent_audit'))}
 });
 await ctx.test('independent-monitoring-survives-workshop-stop-and-monitor-restart-but-new-login-fails-closed',async()=>{
  seedSnapshot();await ctx.stopWorkshop();
  assert.equal((await read()).status,200);assert.equal(JSON.parse((await read()).text).health,'healthy');
  assert.equal((await raw('/monitor/api/workspaces/'+ctx.workspaceId+'/monitoring',{token:cookie,headers:{authorization:'Bearer '+credential}})).status,503);
  assert.equal((await raw('/monitor/api/login',{method:'POST',token:null,headers:{authorization:'Bearer '+credential}})).status,503);
  await ctx.refreshMonitor();await launch();assert.equal((await read()).status,200);
 });
 await ctx.test('independent-monitoring-local-revocation-and-logout-take-effect-while-workshop-is-stopped',async()=>{
  sql(db=>{db.prepare('INSERT INTO businesses VALUES(?,?,?)').run('synthetic','outage','Temporary outage scope');db.prepare('INSERT INTO grants VALUES(?,?,?)').run('alice','synthetic','outage')});
  const target=path.replace('/test/','/outage/');assert.equal((await read(target)).status,200);
  local(store=>store.revoke('alice',{businessId:'synthetic',environment:'outage'}));assert.equal((await read(target)).status,404);
  // A still-authorized business stays readable while upstream revocation delivery is pending.
  assert.equal((await read()).status,200);assert.equal((await raw('/monitor/api/logout',{method:'POST',token:cookie})).status,204);
  assert.equal((await read()).status,401);
  await ctx.restart();await ctx.refreshMonitor();await launch();
  for(let n=0;n<100&&sql(db=>db.prepare("SELECT sync_pending FROM users WHERE subject='alice'").get().sync_pending);n++)await new Promise(r=>setTimeout(r,100));
  assert.equal(sql(db=>db.prepare("SELECT sync_pending FROM users WHERE subject='alice'").get().sync_pending),0);
  credential=await workshopLogin();cookie=await login(credential);assert.equal((await read(target)).status,404);assert.equal((await read()).status,200);
  ctx.report.independentMonitoring={existingSessionDuringWorkshopOutage:true,monitorRestartDuringOutage:true,newLoginRefused:true,localRevocationDuringOutage:true,syntheticOnly:true};
 });
}
