import assert from 'node:assert/strict';
import playwright from 'playwright';
import { writeFile } from 'node:fs/promises';
import { runAccessChecks } from '../access/check.mjs';
import { monitorChecks } from './check.mjs';
import { COOKIE } from './policy.mjs';
import { independentBrowserChecks } from './independent-browser.mjs';
import { workspaceBrowserChecks } from './workspace-browser.mjs';
import { allLogoutBrowserChecks } from './all-browser.mjs';

await runAccessChecks(async ctx => monitorChecks(ctx, async gateway => {
  const { test, report, secret } = ctx, { origin } = gateway;
  const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true,
    args: ['--disable-background-networking', '--ignore-certificate-errors-spki-list=' + gateway.spki] });
  report.browser = { name: 'system Chrome', version: browser.version(), headless: true, tls: 'ephemeral certificate SPKI allowlist; no global TLS bypass' };
  const contexts = []; let page, mode = 'pass';
  const create = async () => {
    const context = await browser.newContext({ serviceWorkers: 'block' }); contexts.push(context);
    await context.route('**/*', route => [origin, ctx.origin].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
    const result = await context.newPage(); result.setDefaultTimeout(12000); return result;
  };
  const workshopLogin = async target => {
    await target.goto(origin);
    await target.getByLabel('Username', { exact: true }).fill('alice'); await target.getByLabel('Password', { exact: true }).fill(ctx.password);
    await target.getByRole('button', { name: 'Sign in', exact: true }).click();
    await target.getByRole('button', { name: 'Open profile menu', exact: true }).waitFor();
    return secret(await target.evaluate(() => localStorage.getItem('authToken')));
  };
  const monitorLogin = async target => {
    await target.goto(origin + '/monitor/'); await target.getByRole('button', { name: '使用工作台身份登录监控', exact: true }).click();
    await target.getByText('已连接监控会话', { exact: true }).waitFor();
    const cookie = (await target.context().cookies(origin)).find(value => value.name === COOKIE); secret(cookie.value); return cookie;
  };
  const workshopPage = async () => {
    const target = await page.context().newPage(); target.setDefaultTimeout(12000); await target.goto(origin);
    await target.getByRole('button', { name: 'Open profile menu', exact: true }).waitFor(); return target;
  };
  const signOut = async target => {
    await target.getByRole('button', { name: 'Open profile menu', exact: true }).click();
    await target.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
  };
  try {
    page = await create();
    await page.route('**/monitor/api/logout', async route => {
      if (mode === 'fail') return route.abort('failed');
      if (mode !== 'lost-ack') return route.continue();
      const headers = await route.request().allHeaders(); assert.equal(headers.origin, origin);
      const cookie = (await page.context().cookies(origin)).find(value => value.name === COOKIE);
      // A separate TLS client consumes the acknowledgement so Playwright cannot apply its Set-Cookie to the browser.
      const response = await gateway.raw('/monitor/api/logout', { method: 'POST', token: cookie.value });
      assert.equal(response.status, 204); report.lostAckProxy = { status: 204, separateCookieJar: true };
      return route.abort('failed');
    });
    let credential, firstCookie;
    await test('chrome-real-password-login-over-tls-and-monitor-exchange', async () => {
      credential = await workshopLogin(page); firstCookie = await monitorLogin(page);
      assert.equal(firstCookie.httpOnly, true); assert.equal(firstCookie.secure, true); assert.equal(firstCookie.sameSite, 'Strict'); assert.equal(firstCookie.path, '/');
      assert.ok(firstCookie.expires > Date.now() / 1000);
      await page.getByText('监控身份：alice', { exact: true }).waitFor();
      await page.getByText('P0 synthetic business · synthetic / test', { exact: true }).waitFor();
      await page.screenshot({ path: 'monitor-connected.png' });
    });
    await test('chrome-refresh-cookie-invisible-to-script-and-business-scope-rechecked', async () => {
      await page.reload(); await page.getByText('已连接监控会话', { exact: true }).waitFor();
      const state = await page.evaluate(() => ({ cookie: document.cookie, local: JSON.stringify(localStorage), session: JSON.stringify(sessionStorage) }));
      assert.ok(!JSON.stringify(state).includes(firstCookie.value)); assert.ok(!state.cookie.includes(COOKIE));
      assert.equal(await page.evaluate(async () => (await fetch('/monitor/api/businesses/synthetic/prod', { headers: { 'X-Mily-Request': 'monitor' } })).status), 404);
    });
    await test('chrome-network-failed-monitor-logout-survives-reload-and-retries', async () => {
      mode = 'fail'; await page.getByRole('button', { name: '退出当前监控会话', exact: true }).click();
      await page.getByText('监控退出尚未确认，请重试。', { exact: true }).waitFor();
      await page.reload(); await page.getByRole('button', { name: '重试退出监控', exact: true }).waitFor();
      assert.equal(await page.locator('#businesses').isVisible(), false);
      assert.equal((await gateway.raw('/monitor/api/session', { token: firstCookie.value })).status, 200);
      await page.screenshot({ path: 'monitor-logout-unconfirmed.png' });
      mode = 'pass'; await page.getByRole('button', { name: '重试退出监控', exact: true }).click();
      await page.getByRole('button', { name: '使用工作台身份登录监控', exact: true }).waitFor();
      assert.equal((await gateway.raw('/monitor/api/session', { token: firstCookie.value })).status, 401);
      assert.equal(await page.evaluate(() => localStorage.getItem('authToken')), credential);
    });
    await test('chrome-lost-monitor-logout-ack-retains-cookie-and-idempotent-retry-clears-it', async () => {
      const cookie = await monitorLogin(page); mode = 'lost-ack';
      await page.getByRole('button', { name: '退出当前监控会话', exact: true }).click();
      await page.getByText('监控退出尚未确认，请重试。', { exact: true }).waitFor();
      assert.ok((await page.context().cookies(origin)).some(value => value.name === COOKIE));
      assert.equal((await gateway.raw('/monitor/api/session', { token: cookie.value })).status, 401);
      await page.reload(); mode = 'pass'; await page.getByRole('button', { name: '重试退出监控', exact: true }).click();
      await page.getByRole('button', { name: '使用工作台身份登录监控', exact: true }).waitFor();
      assert.ok(!(await page.context().cookies(origin)).some(value => value.name === COOKIE));
    });
    await test('chrome-independent-monitor-session-survives-other-context-logout', async () => {
      const second = await create(); await workshopLogin(second); const other = await monitorLogin(second);
      await monitorLogin(page); await page.getByRole('button', { name: '退出当前监控会话', exact: true }).click();
      await page.getByRole('button', { name: '使用工作台身份登录监控', exact: true }).waitFor();
      await second.reload(); await second.getByText('已连接监控会话', { exact: true }).waitFor();
      assert.equal((await gateway.raw('/monitor/api/session', { token: other.value })).status, 200); await second.close();
    });
    await test('chrome-cross-origin-form-logout-rejected-and-session-retained', async () => {
      const cookie = await monitorLogin(page);
      const attacker = await page.context().newPage(); await attacker.goto(ctx.origin);
      await attacker.setContent(`<form method="post" action="${origin}/monitor/api/logout"><button>伪造退出请求</button></form>`);
      const responsePromise = attacker.waitForResponse(response => response.url() === origin + '/monitor/api/logout');
      await attacker.getByRole('button', { name: '伪造退出请求' }).click();
      const response = await responsePromise; assert.equal(response.status(), 403);
      assert.equal(response.headers()['access-control-allow-origin'], undefined);
      assert.equal((await gateway.raw('/monitor/api/session', { token: cookie.value })).status, 200); await attacker.close();
    });
    await test('chrome-workshop-logout-invalidates-linked-monitor-tab-and-preserves-independent-login', async () => {
      const cookie = (await page.context().cookies(origin)).find(value => value.name === COOKIE);
      const second = await create(); await workshopLogin(second); const independent = await monitorLogin(second);
      const workshop = await workshopPage(); await signOut(workshop);
      await workshop.getByLabel('Username', { exact: true }).waitFor();
      await page.getByText('监控尚未登录或会话已失效', { exact: true }).waitFor();
      assert.equal(await page.locator('#businesses').isVisible(), false);
      assert.equal((await gateway.raw('/monitor/api/session', { token: cookie.value })).status, 401);
      assert.equal((await gateway.raw('/monitor/api/session', { token: independent.value })).status, 200);
      await second.reload(); await second.getByText('已连接监控会话', { exact: true }).waitFor();
      await page.screenshot({ path: 'monitor-linked-ended.png' }); await workshop.close(); await second.close();
    });
    await test('chrome-lost-linked-logout-ack-retries-after-refresh-with-both-sessions-already-ended', async () => {
      const token = await workshopLogin(page), cookie = await monitorLogin(page), workshop = await workshopPage();
      let lost = true;
      await workshop.route('**/api/session/logout', async route => {
        if (!lost) return route.continue();
        const headers = await route.request().allHeaders(); assert.equal(headers.origin, origin);
        const response = await gateway.raw('/api/session/logout', { method: 'POST', token: null,
          headers: { authorization: headers.authorization, 'x-mily-request': 'logout' } });
        assert.equal(response.status, 204); report.linkedLostAck = { status: 204, separateClient: true };
        return route.abort('failed');
      });
      await signOut(workshop); await workshop.getByText('Server sign out not confirmed', { exact: true }).waitFor();
      assert.equal(await workshop.evaluate(() => sessionStorage.getItem('mily.pendingLogout')), token);
      assert.equal((await gateway.raw('/monitor/api/session', { token: cookie.value })).status, 401);
      await ctx.refused(() => ctx.open().authenticate(token).whoami(), /invalid session token/);
      await page.reload(); await page.getByText('监控尚未登录或会话已失效', { exact: true }).waitFor();
      await workshop.screenshot({ path: 'linked-logout-unconfirmed.png' });
      await workshop.reload(); lost = false; await workshop.getByRole('button', { name: 'Retry sign out', exact: true }).click();
      await workshop.getByLabel('Username', { exact: true }).waitFor(); await workshop.close();
    });
    await test('chrome-business-response-started-before-linked-logout-cannot-repaint-after-confirmation', async () => {
      await workshopLogin(page); const cookie = await monitorLogin(page), workshop = await workshopPage();
      let release, captured;
      const ready = new Promise(resolve => { captured = resolve; });
      await page.route('**/monitor/api/businesses', async route => {
        const result = await gateway.raw('/monitor/api/businesses', { token: cookie.value }); assert.equal(result.status, 200);
        await new Promise(resolve => { release = resolve; captured(); });
        return route.fulfill({ status: result.status, contentType: 'application/json', body: result.text });
      });
      try {
        await page.getByRole('button', { name: '刷新', exact: true }).click();
        let timer;
        try { await Promise.race([ready, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('delayed response not captured')), 5000); })]); }
        finally { clearTimeout(timer); }
        await signOut(workshop); await workshop.getByLabel('Username', { exact: true }).waitFor();
        await page.getByText('监控尚未登录或会话已失效', { exact: true }).waitFor();
        release(); await page.waitForFunction(() => !document.getElementById('refresh').disabled);
        assert.equal(await page.locator('#businesses').isVisible(), false);
        await page.getByText('监控尚未登录或会话已失效', { exact: true }).waitFor();
      } finally { release?.(); await page.unroute('**/monitor/api/businesses'); await workshop.close(); }
    });
    await workspaceBrowserChecks(ctx,gateway,{page,workshopLogin,monitorLogin,workshopPage,signOut});
    await allLogoutBrowserChecks(ctx,gateway,{page,create,workshopLogin,monitorLogin});
    await independentBrowserChecks(ctx,gateway,{page,workshopLogin,monitorLogin,workshopPage,signOut});
  } catch (error) {
    if (page) { await page.screenshot({ path: 'monitor-failed.png' }); await writeFile('monitor-failed.txt', await page.locator('body').innerText()); }
    throw error;
  } finally { for (const context of contexts) await context.close(); await browser.close(); }
}), { kind: 'https-monitor-browser', selfServiceLogout: true });
