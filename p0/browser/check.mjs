import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { request as httpsRequest } from 'node:https';
import { checkServerIdentity } from 'node:tls';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash, X509Certificate } from 'node:crypto';
import { hashPassword } from 'p0-password';
import { Processes } from '../identity/processes.mjs';
import { COOKIE } from './policy.mjs';
import { linkedChecks } from './linked-checks.mjs';
import { independentChecks } from './independent-checks.mjs';
import { workspaceChecks } from './workspace-checks.mjs';
import { allLogoutChecks } from './all-checks.mjs';

export async function monitorChecks(ctx, browserChecks) {
  const { test, secret } = ctx;
  const children = new Processes(); let gateway, origin, ca, cookie, other, credential;
  const raw = (path, { method = 'GET', token = cookie, headers = {}, trust = true, body } = {}) => new Promise((resolve, reject) => {
    const request = httpsRequest(origin + path, { method, ...(trust ? { ca } : {}),
      checkServerIdentity: (_hostname, certificate) => checkServerIdentity('127.0.0.1', certificate), headers: {
      'sec-fetch-site': 'same-origin', 'x-mily-request': 'monitor', ...(method === 'POST' ? { origin } : {}),
      ...(token ? { cookie: `${COOKIE}=${token}` } : {}), ...headers } }, response => {
      const chunks = []; response.on('data', value => chunks.push(value));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    request.setTimeout(8000, () => request.destroy(new Error('HTTPS_TIMEOUT'))); request.on('error', reject); request.end(body);
  });
  const launch = async () => {
    await children.stop(gateway);
    await writeFile('browser-config.json', JSON.stringify({ upstreamOrigin: ctx.origin, monitorOrigin: ctx.monitorOrigin }));
    gateway = await children.start('browser-gateway', process.execPath, ['browser-server.mjs']); origin = gateway.origin.replace('http:', 'https:');
  };
  const workshopLogin = async () => secret(await ctx.open().login('alice', await hashPassword('alice', ctx.password)));
  const login = async (candidate = credential) => {
    const response = await raw('/monitor/api/login', { method: 'POST', token: null, headers: { authorization: `Bearer ${candidate}` } });
    assert.equal(response.status, 200); assert.deepEqual(JSON.parse(response.text), { authenticated: true });
    const set = response.headers['set-cookie']; assert.equal(set.length, 1);
    assert.match(set[0], /; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=\d+$/);
    return secret(set[0].split(';')[0].slice(COOKIE.length + 1));
  };
  try {
    await ctx.refreshMonitor();
    await writeFile('browser-cert.cnf', '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=127.0.0.1\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'browser-key.pem', '-out', 'browser-cert.pem', '-days', '1', '-config', 'browser-cert.cnf'], { stdio: 'ignore' });
    ca = await readFile('browser-cert.pem');
    const spki = createHash('sha256').update(new X509Certificate(ca).publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
    credential = await workshopLogin();
    await launch();
    await test('tls-certificate-validation-host-boundary-and-private-core-still-rejects-browser', async () => {
      await assert.rejects(raw('/monitor/', { trust: false }), error => error.code === 'DEPTH_ZERO_SELF_SIGNED_CERT');
      assert.equal((await raw('/monitor/')).status, 200);
      assert.equal((await raw('/monitor/', { headers: { host: 'attacker.invalid' } })).status, 421);
      const core = await fetch(ctx.monitorOrigin + '/monitor/v1/businesses', { headers: { origin, authorization: `Bearer ${ctx.monitorToken}` } });
      assert.equal(core.status, 403);
    });
    await test('browser-exchange-secure-cookie-server-identity-and-current-business-scope', async () => {
      cookie = await login(); other = await login(); assert.notEqual(cookie, other);
      const identity = await raw('/monitor/api/session'); assert.equal(identity.status, 200);
      assert.equal(JSON.parse(identity.text).subject, 'alice'); assert.ok(!identity.text.includes(cookie));
      const data = await raw('/monitor/api/businesses'); assert.equal(data.status, 200);
      assert.equal(JSON.parse(data.text).businesses[0].id, 'synthetic'); assert.equal(data.headers['cache-control'], 'no-store');
      assert.equal((await raw('/monitor/api/businesses/synthetic/prod')).status, 404);
      assert.equal((await raw('/monitor/api/businesses/other/test')).status, 404);
    });
    await test('csrf-query-body-bearer-and-ambiguous-cookie-refused-with-session-retained', async () => {
      for (const headers of [{ origin: 'https://attacker.invalid' }, { origin: '' }, { 'sec-fetch-site': 'cross-site' },
        { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': '' }, { 'x-mily-request': '' }]) {
        assert.equal((await raw('/monitor/api/logout', { method: 'POST', headers })).status, 403);
      }
      assert.equal((await raw('/monitor/api/logout?token=not-accepted', { method: 'POST' })).status, 400);
      assert.equal((await raw('/monitor/api/logout', { method: 'POST', headers: { 'content-length': '1' }, body: 'x' })).status, 400);
      assert.equal((await raw('/monitor/api/session', { headers: { authorization: `Bearer ${credential}` } })).status, 400);
      assert.equal((await raw('/monitor/api/session', { headers: { cookie: `${COOKIE}=${cookie}; ${COOKIE}=${other}` } })).status, 400);
      assert.equal((await raw('/monitor/v1/auth/ticket', { method: 'POST' })).status, 404);
      assert.equal((await raw('/monitor/api/logout')).status, 404);
      assert.equal((await raw('/monitor/api/login', { method: 'OPTIONS', headers: { origin: 'https://attacker.invalid' } })).status, 403);
      assert.equal((await raw('/monitor/api/session')).status, 200);
    });
    await test('active-cookie-not-replaced-single-session-logout-and-idempotent-retry', async () => {
      assert.equal((await raw('/monitor/api/login', { method: 'POST', headers: { authorization: `Bearer ${credential}` } })).status, 409);
      const result = await raw('/monitor/api/logout', { method: 'POST' }); assert.equal(result.status, 204);
      assert.match(result.headers['set-cookie'][0], /Max-Age=0$/);
      assert.equal((await raw('/monitor/api/session')).status, 401);
      assert.equal((await raw('/monitor/api/logout', { method: 'POST' })).status, 204);
      assert.equal((await raw('/monitor/api/session', { token: other })).status, 200);
      cookie = await login();
    });
    await test('monitor-outage-refuses-data-and-does-not-confirm-logout-or-clear-cookie', async () => {
      await ctx.stopMonitor();
      assert.equal((await raw('/monitor/api/businesses')).status, 503);
      const failed = await raw('/monitor/api/logout', { method: 'POST' }); assert.equal(failed.status, 503);
      assert.equal(failed.headers['set-cookie'], undefined);
      await ctx.refreshMonitor(); await launch();
      assert.equal((await raw('/monitor/api/session')).status, 200);
    });
    await test('workerd-sigkill-keeps-existing-monitor-cookie-readable-new-login-unavailable', async () => {
      await ctx.stopWorkshop();
      assert.equal((await raw('/monitor/api/businesses')).status, 200);
      assert.equal((await raw('/monitor/')).status, 200);
      assert.equal((await raw('/monitor/api/login', { method: 'POST', token: null, headers: { authorization: `Bearer ${credential}` } })).status, 503);
      await ctx.restart(); await ctx.refreshMonitor(); await launch();
    });
    await test('gateway-sigkill-restart-keeps-persistent-session-and-renders-no-healthy-placeholder', async () => {
      await children.stop(gateway, 'SIGKILL'); await launch();
      assert.equal((await raw('/monitor/api/session')).status, 200);
      const html = await raw('/monitor/'); assert.match(html.text, /健康状态未知/); assert.match(html.headers['content-security-policy'], /frame-ancestors 'none'/);
    });
    await test('gateway-workshop-logout-revokes-linked-monitor-session-without-clearing-unrelated-cookie', async () => {
      assert.equal((await raw('/api', { method: 'POST' })).status, 405);
      const response = await raw('/api/session/logout', { method: 'POST', headers: { authorization: `Bearer ${credential}`, 'x-mily-request': 'logout' } });
      assert.equal(response.status, 204);
      assert.equal(response.headers['set-cookie'], undefined);
      await ctx.refused(() => ctx.open().authenticate(credential).whoami(), /invalid session token/);
      assert.equal((await raw('/monitor/api/session')).status, 401);
      credential = await workshopLogin(); cookie = await login(); other = await login();
    });
    await linkedChecks(ctx, { raw, login, workshopLogin, launch });
    await allLogoutChecks(ctx, { raw, login, workshopLogin, launch });
    await workspaceChecks(ctx,{raw,login,workshopLogin,launch});
    await independentChecks(ctx,{raw,login,workshopLogin,launch});
    if (browserChecks) await browserChecks({ origin, spki, raw, login, get cookie() { return cookie; },
      restoreWorkshop:async()=>{await ctx.restart();await ctx.refreshMonitor();await launch()} });
    await test('operator-disable-immediately-invalidates-existing-browser-cookie', async () => {
      credential = await workshopLogin(); cookie = await login(); other = await login();
      assert.equal((await raw('/monitor/api/session')).status, 200);
      await ctx.disable();
      assert.equal((await raw('/monitor/api/session')).status, 401);
      assert.equal((await raw('/monitor/api/businesses', { token: other })).status, 401);
      assert.equal((await raw('/monitor/api/logout', { method: 'POST' })).status, 204);
    });
  } finally {
    await children.close();
    // Service code only emits startup events; no request headers, tokens or private key material are logged.
    await writeFile('browser-services.log', children.children.map(child => `${child.name}\n${child.log}`).join('\n'));
  }
}
