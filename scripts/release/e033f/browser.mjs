import assert from 'node:assert/strict';
import {createHash,X509Certificate} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {frontend} from './build.mjs';
import {root} from '../../lib/foundation.mjs';

export async function browserRun({ca,origin,session,other,expire,release,output=join(root,'.local/e033f')}) {
  const {chromium}=frontend('playwright');
  const host=new URL(origin).hostname;
  const spki=createHash('sha256').update(new X509Certificate(ca).publicKey.export({type:'spki',format:'der'})).digest('base64');
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--no-proxy-server',
    '--host-resolver-rules=MAP '+host+' 127.0.0.1, MAP * ~NOTFOUND','--ignore-certificate-errors-spki-list='+spki]});
  mkdirSync(output,{recursive:true});
  try {
    const context=await browser.newContext({viewport:{width:1280,height:850},locale:'zh-CN'});
    const page=await context.newPage(),errors=[];
    page.setDefaultTimeout(7000);
    page.on('pageerror',error=>errors.push(error.message));
    async function checkFooter() {
      if(!release) return;
      const footer=page.locator('footer[aria-label="平台版本"]');
      assert(await footer.isVisible());
      assert.equal(await footer.locator('code').innerText(),release.releaseId);
      assert.equal(await footer.locator('time').getAttribute('datetime'),release.builtAt);
      assert.equal(await footer.locator('strong').innerText(),'米立 AI · '+release.version);
      assert(await footer.evaluate(el=>el.scrollWidth<=el.clientWidth));
    }
    if(release) {
      await page.goto(origin);
      await page.locator('#login-form').waitFor();
      await checkFooter();
      await page.locator('footer').screenshot({path:join(output,'footer.png')});
    }
    const login=async token=>{
      await context.addCookies([{name:'__Host-mily_monitor',url:origin,value:token,secure:true,httpOnly:true,sameSite:'Strict'}]);
      await page.goto(origin);
      await page.locator('#businesses').waitFor();
      await page.selectOption('#list','vite-ai/test');
    };
    await login(other);
    assert(await page.locator('#resources').isHidden());
    await login(session);
    if(release&&/e03[67]$/.test(release.version)) {
      await page.selectOption('#list','vite-ai/production');
      await page.locator('#diagnostics').click();
      const panel=page.locator('#diagnostic-panel');
      await panel.locator('.diag-head').waitFor();
      assert.match(await panel.innerText(),/7 \/ 12 有效/);
      assert.match(await panel.innerText(),/ready 未启用.*任务摘要未接入，4 项未知/);
      await page.screenshot({path:join(output,'diagnostics.png'),fullPage:true});
      await panel.locator('summary').last().click();
      await page.setViewportSize({width:390,height:844});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
      await page.screenshot({path:join(output,'diagnostic-mobile.png'),fullPage:true});
      await page.selectOption('#list','vite-ai/test');
      await page.locator('#diagnostics').click();
      await panel.getByText(/2 \/ 2000 点/).waitFor();
      if(release.version.endsWith('e037')) {
        await panel.getByText('生效清单 1.1.0').waitFor();
        await panel.getByText('变更明细与版本核对').click();
        await panel.getByText(/清单 SHA-256 c7703d85/).waitFor();
        const plan=panel.locator('.diag-plan');
        assert.match(await plan.innerText(),/1,536/);
        assert.match(await plan.innerText(),/464/);
        await plan.screenshot({path:join(output,'plan-mobile.png')});
        await page.setViewportSize({width:1280,height:850});
        await plan.screenshot({path:join(output,'plan-desktop.png')});
        await page.setViewportSize({width:390,height:844});
      }
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
      await page.screenshot({path:join(output,'diagnostic-test.png'),fullPage:true});
      await page.evaluate(()=>{
        const original=window.fetch.bind(window);
        window.fetch=async(url,options)=>{
          const response=await original(url,options);
          if(!url.endsWith('/test/diagnostics'))return response;
          window.fetch=original;
          const json=await response.json();
          await new Promise(resolve=>{window.resumeTest=resolve;});
          return Response.json(json);
        };
      });
      await page.locator('#refresh').click();
      await page.waitForFunction(()=>typeof window.resumeTest==='function');
      await page.selectOption('#list','vite-ai/production');
      await page.locator('#diagnostics').click();
      await panel.getByText(/暂无可见计划/).waitFor();
      await page.evaluate(()=>window.resumeTest());
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>resolve())));
      assert.doesNotMatch(await panel.innerText(),/2000 点|approval_delivery/);
      await page.setViewportSize({width:1280,height:960});
      await page.selectOption('#list','vite-ai/test');
    }
    const open=async()=>{
      await page.locator('#resources').click();
      await page.getByText('85.00%',{exact:true}).waitFor();
      assert.equal(await page.locator('.resource-card').count(),2);
    };
    await open();
    await checkFooter();
    await page.screenshot({path:join(output,'desktop.png'),fullPage:true});
    await page.setViewportSize({width:390,height:844});
    await checkFooter();
    await page.screenshot({path:join(output,'mobile.png'),fullPage:true});
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
    await page.locator('#refresh').click();
    await page.getByText('85.00%',{exact:true}).waitFor();
    await page.locator('#product').click();
    // Delay consumption of a real browser response. A test runner's own HTTP
    // client does not have the browser's same-origin Fetch Metadata headers.
    await page.evaluate(()=>{
      const fetch=window.fetch.bind(window);
      window.fetch=async(url,options)=>{
        const res=await fetch(url,options);
        if(!url.endsWith('/test/resources'))return res;
        window.fetch=fetch;
        const saved=await res.json();
        window.captured=res.status;
        await new Promise(resolve=>{window.release=resolve;});
        return Response.json(saved);
      };
    });
    await page.locator('#resources').click();
    await page.waitForFunction(()=>window.captured===200);
    await page.selectOption('#list','vite-ai/production');
    await page.evaluate(()=>window.release());
    await page.locator('#overview .summary').waitFor();
    await checkFooter();
    if(release) {
      assert.match(await page.locator('.score strong').innerText(),/7\s*\/\s*12/);
      assert.match(await page.locator('.explanation').innerText(),/未启用 ready.*4 项结果未知/);
      await page.screenshot({path:join(output,'overview.png'),fullPage:true});
    }
    assert(await page.locator('#resources').isHidden());
    assert.equal(await page.locator('#resource-panel').textContent(),'');
    await page.selectOption('#list','vite-ai/test');
    await open();
    expire();
    await page.locator('#refresh').click();
    await page.locator('#resources').waitFor({state:'hidden'});
    await page.locator('#overview .summary').waitFor();
    assert.equal(await page.locator('#resource-panel').textContent(),'');
    assert.deepEqual(errors,[]);
    return {desktop:true,mobile:true,delayedSwitch:true,revokedReader:true};
  } finally {await browser.close();}
}
