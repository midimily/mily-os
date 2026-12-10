import assert from 'node:assert/strict';
import playwright from 'playwright';
import { runAccessChecks } from './check.mjs';

await runAccessChecks(async ({ test, report, origin, password, secret, open, disable }) => {
  const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-background-networking'] });
  report.browser = { name: 'system Chrome', version: browser.version(), headless: true, profile: 'temporary isolated context', network: 'loopback app only' };
  const context = await browser.newContext({ serviceWorkers: 'block' });
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const page = await context.newPage(); page.setDefaultTimeout(12000);
  const signIn = async (value = password) => {
    await page.getByLabel('Username', { exact: true }).fill('alice');
    await page.getByLabel('Password', { exact: true }).fill(value);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  };
  try {
    await test('browser-closed-signup-and-wrong-password', async () => {
      await page.goto(origin + '/signup');
      await page.getByText('Signups are closed', { exact: true }).waitFor();
      assert.equal(await page.locator('input[type=password]').count(), 0);
      await page.goto(origin + '/');
      await page.getByLabel('Username', { exact: true }).waitFor();
      assert.equal(await page.getByRole('link', { name: 'Create one', exact: true }).count(), 0);
      await signIn('wrong-password');
      await page.getByText('Invalid username or password', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem('authToken')), null);
      await page.screenshot({ path: 'browser-login.png' });
    });
    await test('browser-real-argon2-login-and-refresh', async () => {
      await signIn();
      await page.getByRole('button', { name: 'Open profile menu', exact: true }).waitFor();
      const token = secret(await page.evaluate(() => localStorage.getItem('authToken'))); assert.ok(token);
      const auth = await open().authenticate(token);
      try { assert.equal((await auth.whoami()).id, 'alice'); } finally { auth[Symbol.dispose](); }
      await page.reload();
      await page.getByRole('button', { name: 'Open profile menu', exact: true }).waitFor();
      await page.screenshot({ path: 'browser-home.png' });
    });
    await test('browser-signout-clears-local-state-server-token-limit-recorded', async () => {
      const token = secret(await page.evaluate(() => localStorage.getItem('authToken')));
      await page.getByRole('button', { name: 'Open profile menu', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
      await page.getByLabel('Username', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem('authToken')), null);
      await page.reload(); await page.getByLabel('Username', { exact: true }).waitFor();
      // Record upstream behavior honestly: UI signout is local, unlike signed revocation.
      const auth = await open().authenticate(token);
      try { assert.equal((await auth.whoami()).id, 'alice'); } finally { auth[Symbol.dispose](); }
      report.browser.signout = 'local state only; server credential remains valid until explicit revocation';
    });
    await test('browser-disabled-user-loses-session-and-cannot-sign-in', async () => {
      await signIn(); await page.getByRole('button', { name: 'Open profile menu', exact: true }).waitFor();
      secret(await page.evaluate(() => localStorage.getItem('authToken')));
      await disable(); await page.reload();
      await page.getByText(/^Authentication error:/).or(page.getByLabel('Username', { exact: true })).first().waitFor();
      assert.equal(await page.getByRole('button', { name: 'Open profile menu', exact: true }).count(), 0);
      await page.screenshot({ path: 'browser-disabled.png' });
      assert.equal(await page.evaluate(() => localStorage.getItem('authToken')), null);
      await page.reload();
      await signIn(); await page.getByText('invalid session token', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem('authToken')), null);
      await page.screenshot({ path: 'browser-disabled-login.png' });
    });
  } finally { await context.close(); await browser.close(); }
});
