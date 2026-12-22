import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {HostQueue} from '../collector/queue.mjs';
import {validateApplication} from '../collector/application-protocol.mjs';
import {flush} from '../collector/client.mjs';

// A second browser context shares only the lab session. No production URLs or credentials.
export async function productBrowserChecks({browser,test,context,origin}) {
  const isolated = await browser.newContext();
  const hosts = new HostQueue(resolve('product-host.sqlite'));
  const apps = new HostQueue(resolve('product-app.sqlite'),validateApplication);
  const path = '**/monitor/api/businesses/vite-ai/production/overview';
  const service = {unit:'viteai-product.service',state:'pass',reason:'ok',restarts:0};
  const values = http => ({healthProfile:'product-v1',service,live:http,ready:http,task:null,taskError:'not_configured'});
  async function send(queue, data) {
    queue.enqueue(data,Date.now());
    const endpoint=origin+'/collector/v1/'+(queue===hosts?'host':'application');
    const result=await flush(queue,{endpoint,caFile:resolve('tls-cert.pem'),credentialFile:resolve('overview-key.txt')});
    assert.equal(result.acknowledged,true);
    assert.equal(queue.status().queued,0);
  }
  try {
    await isolated.addCookies(await context.cookies());
    const page=await isolated.newPage();
    page.setDefaultTimeout(6000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const score=n=>page.locator('.score strong').filter({hasText:n+' / 12'}).waitFor();
    await page.clock.install();
    await test('chrome-overview-dual-https-receipts-passive-coverage-and-mobile-layout',async()=>{
      await send(hosts,{cpu:0.143,memory:0.454,disk:0.673,inode:0.384,uptime:641200});
      await send(apps,values({state:'unknown',reason:'not_configured'}));
      await page.goto(origin);
      await score(6);
      await page.click('.counter.unknown');
      assert.equal(await page.inputValue('#list'),'vite-ai/production');
      assert.equal(await page.locator('.metric').count(),12);
      assert.match(await page.innerText('.explanation'),/未启用 live 和 ready/);
      assert.equal(await page.innerText('.context h2'),'健康未知');
      await page.screenshot({path:'overview-desktop.png',fullPage:true});
      await page.setViewportSize({width:390,height:844});
      assert.equal(await page.innerText('#environment'),'production');
      assert.ok(await page.locator('#environment').evaluate(el=>el.scrollWidth<=el.clientWidth));
      await page.screenshot({path:'overview-mobile.png',fullPage:true});
      await page.click('#evidence-host summary');
      assert.match(await page.innerText('#evidence-host'),/overview-lab:.*:1/);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      await page.setViewportSize({width:1280,height:850});
    });
    await test('chrome-overview-minute-refresh-retains-open-evidence-and-expires-during-delayed-read',async()=>{
      await send(apps,values({state:'pass',reason:'ok'}));
      await page.clock.fastForward(61000);
      await score(8);
      assert.equal(await page.locator('#evidence-host').evaluate(d=>d.open),true);
      // Hold the decoded response, not the network request. Even an unavoidable late
      // completion after switching scopes must not repaint the prior environment.
      await page.evaluate(()=>{
        const decode=Response.prototype.json;
        Response.prototype.json=async function(){
          const data=await decode.call(this);
          if(!this.url.endsWith('/vite-ai/production/overview'))return data;
          Response.prototype.json=decode;
          await new Promise(resolve=>{window.resumeOverview=resolve});
          return data;
        };
      });
      await page.clock.fastForward(61000);
      await page.waitForFunction(()=>!!window.resumeOverview);
      await page.clock.fastForward(181000);
      await score(0);
      await page.click('.counter.expired');
      assert.equal(await page.locator('.metric .pass').count(),0);
      assert.match(await page.innerText('.explanation'),/8 项证据已过期/);
      await page.selectOption('#list','vite-ai/test');
      await score(0);
      await page.click('.counter.unknown');
      await page.getByText(/当前环境尚未登记采集端/).waitFor();
      await page.evaluate(()=>window.resumeOverview());
      await score(0);
      assert.equal(await page.innerText('#environment'),'test');
      assert.doesNotMatch(await page.innerText('#overview'),/overview-lab|14.3%/);
    });
    await test('chrome-overview-error-removes-old-values-and-next-read-can-recover',async()=>{
      await page.selectOption('#list','vite-ai/production');
      await score(8);
      await page.route(path,route=>route.fulfill({status:503,body:'{}'}),{times:1});
      await page.clock.fastForward(61000);
      await page.getByText(/读取失败，当前状态未知/).waitFor();
      assert.equal(await page.locator('.metric').count(),0);
      await page.clock.fastForward(61000);
      await score(8);
    });
    await test('chrome-overview-lost-grant-clears-selection-stops-refresh-and-hides-evidence',async()=>{
      let reads=0;
      await page.route(path,route=>{reads++;return route.fulfill({status:404,body:'{}'})});
      await page.clock.fastForward(61000);
      await page.getByText('会话或业务授权已失效，请刷新。',{exact:true}).waitFor();
      assert.equal(await page.locator('#list option').count(),0);
      assert.equal(await page.textContent('#overview'),'');
      await page.clock.fastForward(120000);
      assert.equal(reads,1);
      assert.deepEqual(errors,[]);
    });
  } finally {hosts.close();apps.close();await isolated.close()}
}
