import assert from 'node:assert/strict';
import playwright from 'playwright';
import { writeFile } from 'node:fs/promises';
import { runAccessChecks } from '../access/check.mjs';
import { logoutChecks } from './check.mjs';

await runAccessChecks(async ctx => {
  const checks = await logoutChecks(ctx);
  const {test, report, secret} = ctx, origin = ctx.origin;
  const browser = await playwright.chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking']});
  const contexts = [];
  let mode = 'pass', release, activePage;
  const newPage = async () => {
    const context = await browser.newContext({serviceWorkers:'block'}); contexts.push(context);
    await context.route('**/*', route => new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
    const page = await context.newPage(); page.setDefaultTimeout(12000); return page;
  };
  report.browser = {name:'system Chrome',version:browser.version(),headless:true,profile:'temporary isolated contexts'};
  const signIn = async page => {
    await page.goto(origin);
    await page.getByLabel('Username',{exact:true}).fill('alice');
    await page.getByLabel('Password',{exact:true}).fill(ctx.password);
    await page.getByRole('button',{name:'Sign in',exact:true}).click();
    await page.getByRole('button',{name:'Open profile menu',exact:true}).waitFor();
    return secret(await page.evaluate(()=>localStorage.getItem('authToken')));
  };
  const signOut = async page => {
    await page.getByRole('button',{name:'Open profile menu',exact:true}).click();
    await page.getByRole('menuitem',{name:'Sign out',exact:true}).click();
  };
  try {
    const page = await newPage(); activePage = page;
    await page.route('**/api/session/logout',async route=>{
      if(mode==='fail') return route.abort('failed');
      if(mode==='delay') await new Promise(resolve=>{release=resolve});
      if(mode!=='lost-ack') return route.continue();
      // Playwright's API replay omits Chromium's late-added Fetch Metadata.
      // Only this explicit lost-ack proxy reconstructs the same-origin request;
      // ordinary successful logouts travel directly through the browser network.
      const headers = await route.request().allHeaders();
      assert.equal(headers.origin,origin);
      const response = await route.fetch({maxRedirects:0,headers:{...headers,'sec-fetch-site':'same-origin'}});
      report.lostAckProxy = {status:response.status(), fetchMetadataReconstructed:true};
      assert.equal(response.status(),204); return route.abort('failed');
    });
    await test('browser-server-confirmed-logout-waits-and-invalidates-copied-token',async()=>{
      const token = await signIn(page); mode='delay'; await signOut(page);
      await page.getByText('Signing out…',{exact:true}).waitFor();
      assert.equal(await page.evaluate(()=>localStorage.getItem('authToken')),token); await checks.alive(token);
      assert.ok(release); mode='pass'; release();
      await page.getByLabel('Username',{exact:true}).waitFor();
      assert.equal(await page.evaluate(()=>localStorage.getItem('authToken')),null);
      assert.equal(await page.evaluate(()=>sessionStorage.getItem('mily.pendingLogout')),null);
      await checks.dead(token); await checks.alive(checks.other);
      await page.screenshot({path:'logout-confirmed.png'});
    });
    await test('browser-offline-logout-remains-unconfirmed-after-reload-then-retries',async()=>{
      const token = await signIn(page); mode='fail'; await signOut(page);
      await page.getByText('Server sign out not confirmed',{exact:true}).waitFor(); await checks.alive(token);
      await page.reload(); await page.getByRole('button',{name:'Retry sign out',exact:true}).waitFor();
      assert.equal(await page.getByRole('button',{name:'Open profile menu',exact:true}).count(),0);
      await page.screenshot({path:'logout-unconfirmed.png'});
      mode='pass'; await page.getByRole('button',{name:'Retry sign out',exact:true}).click();
      await page.getByLabel('Username',{exact:true}).waitFor(); await checks.dead(token);
    });
    await test('browser-lost-server-ack-retries-idempotently',async()=>{
      const token = await signIn(page); mode='lost-ack'; await signOut(page);
      await page.getByText('Server sign out not confirmed',{exact:true}).waitFor(); await checks.dead(token);
      assert.equal(await page.evaluate(()=>sessionStorage.getItem('mily.pendingLogout')),token);
      await page.reload(); mode='pass'; await page.getByRole('button',{name:'Retry sign out',exact:true}).click();
      await page.getByLabel('Username',{exact:true}).waitFor(); await checks.alive(checks.other);
    });
    await test('browser-other-device-session-survives-current-device-logout',async()=>{
      const token = await signIn(page), second = await newPage(), otherToken = await signIn(second);
      assert.notEqual(token,otherToken); await signOut(page);
      await page.getByLabel('Username',{exact:true}).waitFor(); await checks.dead(token);
      await second.reload(); await second.getByRole('button',{name:'Open profile menu',exact:true}).waitFor();
      assert.equal(await second.evaluate(()=>localStorage.getItem('authToken')),otherToken); await checks.alive(otherToken);
      await second.close();
    });
    await test('browser-owner-workspace-route-can-complete-server-logout',async()=>{
      const token = await signIn(page);
      await page.goto(origin+'/workspace/'+ctx.workspaceId);
      await signOut(page); await page.getByLabel('Username',{exact:true}).waitFor(); await checks.dead(token);
      await page.reload(); await page.getByLabel('Username',{exact:true}).waitFor();
    });
  } catch(error) {
    if(activePage) { await activePage.screenshot({path:'logout-failed.png'}); await writeFile('logout-failed.txt',await activePage.locator('body').innerText()); }
    throw error;
  } finally { for(const context of contexts) await context.close(); await browser.close(); }
},{kind:'server-logout-browser'});
