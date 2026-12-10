import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';

export async function allLogoutChecks(ctx, gateway) {
  const { raw, login, workshopLogin, launch } = gateway;
  const info = async token => { const result=await raw('/monitor/api/session',{token}); assert.equal(result.status,200); return JSON.parse(result.text); };
  const send = (token,id,ref,method='POST',headers={}) => raw('/monitor/api/logout-all',{method,token,
    headers:{'x-mily-logout-id':id,...(ref?{'x-mily-session-ref':ref}:{}),...headers}});
  const wait = async (token,id) => {
    for (let n=0;n<150;n++) {
      const result=await send(token,id,undefined,'GET'); assert.ok([200,202].includes(result.status));
      if (JSON.parse(result.text).status==='complete') return;
      await delay(100);
    }
    throw new Error('all-device signed confirmation timeout');
  };
  const dead = credential => ctx.refused(() => ctx.open().authenticate(credential).whoami(), /invalid session token/);
  await ctx.test('all-device-request-csrf-proof-and-audit-boundaries-preserve-session-on-refusal',async()=>{
    const credential=await workshopLogin(), token=await login(credential), session=await info(token), id=randomUUID();
    assert.equal(session.capabilities.logoutAll,true);
    assert.equal((await send(token,id,session.sessionRef,'POST',{origin:'https://attacker.invalid'})).status,403);
    assert.equal((await send(token,id,randomUUID())).status,401);
    assert.equal((await send(token,'invalid',session.sessionRef)).status,400);
    assert.equal((await raw('/monitor/api/logout-all?subject=bob',{method:'POST',token})).status,400);
    assert.equal((await raw('/monitor/api/logout-all',{method:'POST',token,headers:{'content-length':'1'},body:'x'})).status,400);
    const db=new DatabaseSync('identity.sqlite');
    try {
      db.exec("CREATE TRIGGER all_audit_failure BEFORE INSERT ON audit WHEN NEW.action='logout.all.request' BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END");
      assert.equal((await send(token,id,session.sessionRef)).status,503);
      assert.equal(db.prepare('SELECT count(*) n FROM all_logout_requests').get().n,0);
    } finally {db.exec('DROP TRIGGER IF EXISTS all_audit_failure');db.close();}
    assert.equal((await info(token)).subject,'alice'); assert.equal((await ctx.open().authenticate(credential).whoami()).id,'alice');
  });
  await ctx.test('all-device-signed-confirmation-revokes-own-devices-tickets-and-workspace-not-other-account',async()=>{
    const a=await workshopLogin(), b=await workshopLogin(), bob=await ctx.otherCredential();
    const first=await login(a), second=await login(b), other=await login(bob), session=await info(first), id=randomUUID();
    const auth=ctx.keep(await ctx.open().authenticate(b)), workspace=ctx.keep(await auth.openWorkspace(ctx.workspaceId));
    assert.ok((await workspace.getMetadata()).id);
    const ticketResponse=await fetch(ctx.monitorOrigin+'/monitor/v1/auth/ticket',{method:'POST',headers:{authorization:`Bearer ${a}`}});
    assert.equal(ticketResponse.status,200); const ticket=ctx.secret((await ticketResponse.json()).ticket);
    assert.equal((await send(first,id,session.sessionRef)).status,202);
    assert.equal((await raw('/monitor/api/businesses',{token:first})).status,401);
    assert.equal((await raw('/monitor/api/businesses',{token:second})).status,401);
    await wait(first,id); await dead(a); await dead(b);
    for(const action of [()=>auth.whoami(),()=>workspace.getMetadata(),()=>workspace.setTitle('Must not write')]) {
      await ctx.refused(action,/no longer authorized|closed|disconnected|disposed|broken|invalid session/i);
    }
    const rejected=await fetch(ctx.monitorOrigin+'/monitor/v1/auth/session',{method:'POST',headers:{authorization:`Bearer ${ticket}`}});
    assert.equal(rejected.status,401);
    assert.equal((await ctx.open().authenticate(bob).whoami()).id,'bob'); assert.equal((await info(other)).subject,'bob');
    const freshCredential=await workshopLogin(), fresh=await login(freshCredential);
    const repeat=await send(first,id,session.sessionRef); assert.equal(repeat.status,200); assert.equal(repeat.headers['set-cookie'],undefined);
    assert.equal((await send(first,randomUUID(),session.sessionRef)).status,401);
    assert.equal((await send(other,id,undefined,'GET')).status,401);
    assert.equal((await info(fresh)).subject,'alice'); assert.equal((await raw('/monitor/api/businesses',{token:fresh})).status,200);
  });
  await ctx.test('all-device-outage-and-restart-continue-durable-background-work-without-browser-resubmission',async()=>{
    const credential=await workshopLogin(), token=await login(credential), session=await info(token), id=randomUUID();
    await ctx.stopWorkshop(); assert.equal((await send(token,id,session.sessionRef)).status,202);
    assert.equal((await raw('/monitor/api/session',{token})).status,401);
    await delay(1200); await ctx.refreshMonitor(); await launch();
    assert.equal(JSON.parse((await send(token,id,undefined,'GET')).text).status,'pending');
    await ctx.restart(); await ctx.refreshMonitor(); await launch();
    await wait(token,id); await dead(credential);
  });
  await ctx.test('all-device-confirmation-audit-failure-retains-pending-until-background-retry',async()=>{
    const credential=await workshopLogin(), token=await login(credential), session=await info(token), id=randomUUID();
    const db=new DatabaseSync('identity.sqlite');
    try {
      db.exec("CREATE TRIGGER all_audit_failure BEFORE INSERT ON audit WHEN NEW.action='logout.all.confirm' BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END");
      assert.equal((await send(token,id,session.sessionRef)).status,202);
      let failed=false;
      for(let n=0;n<60;n++) {
        failed=db.prepare("SELECT attempts FROM revocation_jobs WHERE subject='alice'").get()?.attempts>0;
        if(failed)break; await delay(100);
      }
      assert.equal(failed,true); await dead(credential);
      assert.equal(JSON.parse((await send(token,id,undefined,'GET')).text).status,'pending');
      assert.equal((await raw('/monitor/api/session',{token})).status,401);
    } finally {db.exec('DROP TRIGGER IF EXISTS all_audit_failure');db.close();}
    await wait(token,id);
  });
}
