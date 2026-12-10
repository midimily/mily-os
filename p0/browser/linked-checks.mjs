import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

export async function linkedChecks(ctx, gateway) {
  const { raw, login, workshopLogin, launch } = gateway;
  const end = credential => raw('/api/session/logout', { method: 'POST', headers: {
    authorization: `Bearer ${credential}`, 'x-mily-request': 'logout' } });
  const core = (path, token) => fetch(ctx.monitorOrigin + '/monitor/v1/' + path, { method: 'POST',
    headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) });
  const alive = async credential => assert.equal((await ctx.open().authenticate(credential).whoami()).id, 'alice');
  const dead = credential => ctx.refused(() => ctx.open().authenticate(credential).whoami(), /invalid session token/);
  const data = token => raw('/monitor/api/businesses', { token });
  await ctx.test('linked-logout-revokes-issued-tickets-and-old-workspace-but-preserves-other-logins', async () => {
    const a = await workshopLogin(), b = await workshopLogin();
    const aCookie = await login(a), bCookie = await login(b);
    const ticketResponse = await core('auth/ticket', a); assert.equal(ticketResponse.status, 200);
    const ticket = ctx.secret((await ticketResponse.json()).ticket);
    const auth = ctx.keep(await ctx.open().authenticate(a));
    const workspace = ctx.keep(await auth.openWorkspace(ctx.workspaceId));
    assert.ok((await workspace.getMetadata()).id);
    assert.equal((await end(a)).status, 204);
    await dead(a);
    for (const action of [() => auth.whoami(), () => workspace.getMetadata(), () => workspace.setTitle('Must not write')]) {
      await ctx.refused(action, /no longer authorized|closed|disconnected|disposed|broken|invalid session/i);
    }
    assert.equal((await data(aCookie)).status, 401); assert.equal((await core('auth/session', ticket)).status, 401);
    const c = await workshopLogin(), cCookie = await login(c);
    const repeated = await Promise.all([end(a), end(a), end(a)]); assert.ok(repeated.every(response => response.status === 204));
    await alive(b); await alive(c); assert.equal((await data(bCookie)).status, 200); assert.equal((await data(cCookie)).status, 200);
  });
  await ctx.test('linked-logout-workerd-outage-persists-monitor-denial-across-core-and-gateway-restart', async () => {
    const credential = await workshopLogin(), cookie = await login(credential);
    await ctx.stopWorkshop();
    assert.equal((await end(credential)).status, 503); assert.equal((await data(cookie)).status, 401);
    await ctx.refreshMonitor(); await launch();
    assert.equal((await data(cookie)).status, 401); assert.equal((await end(credential)).status, 503);
    await ctx.restart(); await ctx.refreshMonitor(); await launch();
    assert.equal((await end(credential)).status, 204); await dead(credential);
    assert.equal((await data(cookie)).status, 401);
  });
  await ctx.test('linked-logout-audit-failures-before-and-after-upstream-dispatch-remain-unconfirmed', async () => {
    const credential = await workshopLogin(), cookie = await login(credential);
    const db = new DatabaseSync('identity.sqlite');
    try {
      db.exec("CREATE TRIGGER linked_audit_failure BEFORE INSERT ON audit WHEN NEW.action='credential.logout.begin' BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END");
      assert.equal((await end(credential)).status, 503); await alive(credential); assert.equal((await data(cookie)).status, 200);
      db.exec("DROP TRIGGER linked_audit_failure; CREATE TRIGGER linked_audit_failure BEFORE INSERT ON audit WHEN NEW.action='credential.logout.confirm' BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END");
      assert.equal((await end(credential)).status, 503); await dead(credential); assert.equal((await data(cookie)).status, 401);
    } finally { db.exec('DROP TRIGGER IF EXISTS linked_audit_failure'); db.close(); }
    assert.equal((await end(credential)).status, 204); assert.equal((await data(cookie)).status, 401);
  });
  await ctx.test('linked-logout-core-outage-cannot-report-success-or-end-only-the-workshop', async () => {
    const credential = await workshopLogin(), cookie = await login(credential);
    await ctx.stopMonitor(); assert.equal((await end(credential)).status, 503); await alive(credential);
    await ctx.refreshMonitor(); await launch(); assert.equal((await data(cookie)).status, 200);
    assert.equal((await end(credential)).status, 204); await dead(credential); assert.equal((await data(cookie)).status, 401);
  });
}
