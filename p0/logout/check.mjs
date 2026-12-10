import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { hashPassword } from 'p0-password';

export async function logoutChecks(ctx) {
  const {test, secret, open, keep, refused, workspaceId} = ctx;
  let token, other, bob, oldAuth, oldWorkspace, otherAuth, fresh;
  const headers = value => ({Origin: ctx.origin, 'Sec-Fetch-Site': 'same-origin', 'X-Mily-Request': 'logout', Authorization: `Bearer ${value}`});
  const logout = (value, options = {}) => fetch(ctx.origin + '/api/session/logout', {method:'POST', headers:headers(value), signal:AbortSignal.timeout(5000), ...options});
  const auth = async value => keep(await open().authenticate(value));
  const alive = async value => assert.equal((await (await auth(value)).whoami()).type, 'user');
  const dead = async value => refused(async () => { const stub = await open().authenticate(value); keep(stub); await stub.whoami(); }, /invalid session token/);
  const login = async () => secret(await open().login('alice', await hashPassword('alice', ctx.password)));
  await test('logout-preconditions-have-independent-credentials-and-workspace', async () => {
    token = await login(); other = await login(); assert.notEqual(token, other);
    oldAuth = await auth(token); otherAuth = await auth(other); oldWorkspace = keep(await oldAuth.openWorkspace(workspaceId));
    assert.equal((await oldWorkspace.getMetadata()).title, 'P0 private workspace');
    await ctx.refreshMonitor();
  });
  await test('logout-method-origin-cookie-body-and-credential-boundaries', async () => {
    for (const [options, status] of [
      [{method:'GET'},405], [{headers:{Authorization:`Bearer ${token}`}},403],
      [{headers:{...headers(token),Origin:'http://evil.invalid'}},403],
      [{headers:{...headers(token),'Sec-Fetch-Site':'cross-site'}},403],
      [{headers:{...headers(token),Cookie:'session=not-authority'}},403],
      [{headers:{...headers(token),'X-Mily-Request':'wrong'}},403],
      [{headers:{...headers(token),Authorization:'Bearer invalid'}},401],
      [{body:'not-allowed'},400],
    ]) { const response = await logout(token, options); assert.equal(response.status,status); assert.equal(response.headers.get('access-control-allow-origin'),null); await alive(token); }
    const query = await fetch(ctx.origin+'/api/session/logout?extra=1', {method:'POST',headers:headers(token)}); assert.equal(query.status,400);
    // Alice's secret paired with another username must not revoke Alice's actual credential.
    assert.equal((await logout(token.replace(/^alice:/,'bob:'))).status,204); await alive(token); await alive(other);
    assert.equal((await logout(`missing:${randomBytes(32).toString('base64')}`)).status,204);
  });
  await test('logout-invalidates-copied-token-and-live-workspace-only-for-that-session', async () => {
    const response = await logout(token); assert.equal(response.status,204); assert.equal(response.headers.get('cache-control'),'no-store'); assert.equal(await response.text(),'');
    await dead(token);
    for (const action of [() => oldAuth.whoami(), () => oldWorkspace.getMetadata(), () => oldWorkspace.setTitle('Must not write')]) {
      await refused(action, /no longer authorized|closed|disconnected|disposed|broken|invalid session/i);
    }
    assert.equal((await otherAuth.whoami()).id,'alice');
    assert.equal((await keep(await otherAuth.openWorkspace(workspaceId)).getMetadata()).title,'P0 private workspace');
  });
  await test('duplicate-concurrent-logouts-do-not-revoke-newer-credentials', async () => {
    fresh = await login(); const responses = await Promise.all(Array.from({length:4},()=>logout(token)));
    assert.ok(responses.every(response=>response.status===204)); await alive(fresh); await alive(other);
  });
  await test('ended-workshop-token-cannot-mint-ticket-existing-monitor-session-is-independent', async () => {
    const request = value => fetch(ctx.monitorOrigin+'/monitor/v1/auth/ticket',{method:'POST',headers:{Authorization:`Bearer ${value}`}});
    assert.equal((await request(token)).status,401);
    const allowed = await request(fresh); assert.equal(allowed.status,200); secret((await allowed.json()).ticket);
    const existing = await fetch(ctx.monitorOrigin+'/monitor/v1/businesses',{headers:{Authorization:`Bearer ${ctx.monitorToken}`}});
    assert.equal(existing.status,200); assert.equal((await existing.json()).businesses.length,1);
  });
  await test('restart-preserves-ended-session-and-keeps-other-session-valid', async () => {
    await ctx.restart(); await dead(token); await alive(other); await alive(fresh);
    assert.equal((await logout(token)).status,204); await alive(fresh);
    const response = await logout(fresh); assert.equal(response.status,204); await dead(fresh); await alive(other);
  });
  return {login, auth, alive, dead, logout, other};
}
