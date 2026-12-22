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
    const dashboard=release?.version.endsWith('e050');
    async function navigate(id){
      if(dashboard&&!await page.isVisible('#'+id))await page.click('#more');
      await page.click('#'+id);
    }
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
      if(dashboard||/e04[89]$/.test(release.version))assert(await page.locator('#change-password').isHidden());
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
    if(dashboard||/e04[12789]$/.test(release?.version)){
      await page.selectOption('#list','vite-ai/production');
      assert(await page.locator('#usage').isHidden());
    }
    await login(session);
    if(dashboard||/e04[89]$/.test(release?.version)){
      for(const width of [1280,390]){
        await page.setViewportSize({width,height:844});
        if(dashboard)await page.click('#account summary');
        await page.click('#change-password');
        const modal=page.locator('#password-dialog');
        await modal.waitFor();
        assert(await modal.evaluate(e=>e.scrollWidth<=e.clientWidth&&e.getBoundingClientRect().right<=innerWidth));
        assert((await page.locator('#password-user').inputValue()).length>0);
        await page.screenshot({path:join(output,'password-'+width+'.png')});
        await page.fill('#current-password','synthetic-old-value');
        await page.fill('#new-password','synthetic-new-value');
        await page.fill('#repeat-password','synthetic-mismatch');
        await page.click('#password-save');
        await page.getByText('两次输入的新密码不一致。').waitFor();
        await page.keyboard.press('Escape');
        await modal.waitFor({state:'hidden'});
        for(const field of ['current-password','new-password','repeat-password'])
          assert.equal(await page.locator('#'+field).inputValue(),'');
      }
      await page.setViewportSize({width:1280,height:850});
    }
    if(dashboard||/e04[789]$/.test(release?.version)){
      const panel=page.locator('#diagnostic-panel');
      const show=async()=>{
        await page.click('#rollout');
        await panel.locator('.roll-head').waitFor();
        await panel.getByText(release.releaseId,{exact:true}).waitFor();
        assert.match(await panel.innerText(),/vite-ai · 发送/);
        assert.match(await panel.innerText(),/mily-os · 接收/);
      };
      await show();
      assert.match(await panel.innerText(),/1\.1\.0/);
      await page.selectOption('#list','vite-ai/production');
      await panel.getByRole('heading',{name:'当前环境暂无可见计划',exact:true}).waitFor();
      assert.doesNotMatch(await panel.innerText(),/1\.1\.0|清单 SHA|审批提醒|剩余点数|vite-ai \/ test/);
      for(const width of [1280,390]){
        await page.setViewportSize({width,height:844});
        const height=await page.evaluate(()=>document.documentElement.scrollHeight);
        await page.setViewportSize({width,height});
        await page.evaluate(()=>window.scrollTo(0,0));
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&document.querySelectorAll('.roll-head').length===1));
        await page.screenshot({path:join(output,'progress-'+width+'.png')});
      }
      await page.setViewportSize({width:1280,height:850});
    }
    if(dashboard||release&&/e0(3[678]|4[12789])$/.test(release.version)) {
      await page.selectOption('#list','vite-ai/production');
      if(dashboard||/e04[12789]$/.test(release.version))await (await import('../e041/browser.mjs')).checkUsage(page,output);
      if(dashboard||/e0(38|4[12789])$/.test(release.version)) {
        await page.locator('#trends').click();
        const trends=page.locator('#trend-panel');
        const chart=trends.locator('[role=slider]').first();
        await chart.waitFor();
        await chart.press('ArrowLeft');
        assert.match(await trends.innerText(),/55 \/ 60/);
        await page.screenshot({path:join(output,'trends.png')});
        await page.setViewportSize({width:390,height:844});
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
        await chart.scrollIntoViewIfNeeded();
        await page.screenshot({path:join(output,'trends-mobile.png')});
        await trends.getByText('24 小时',{exact:true}).click();
        await trends.getByText(/每格 15 分钟/).waitFor();
        await trends.getByText('7 天',{exact:true}).click();
        await trends.getByText(/每格 60 分钟/).waitFor();
        await page.selectOption('#list','vite-ai/test');
        assert.equal(await trends.innerText(),'');
        await page.locator('#trends').click();
        await trends.locator('select option').nth(1).waitFor({state:'attached'});
        await trends.locator('select').selectOption('1');
        await trends.getByText(/累计 85.0%/).waitFor();
        await page.selectOption('#list','vite-ai/production');
        await page.setViewportSize({width:1280,height:850});
      }
      if(dashboard||/e04[25789]$/.test(release.version)){
        await page.locator('#insights').click();
        const center=page.locator('#diagnostic-panel');
        await center.getByText(dashboard?'本地检查':'智能诊断中心').waitFor();
        assert.match(await center.innerText(),/未调用 OpenAI/);
        await center.getByText('关键任务摘要尚未接入').waitFor();
        if(dashboard||release.version.endsWith('e049')){
          const {exerciseRobotCard}=await import('../e049/browser-bot.mjs');
          await exerciseRobotCard(page,origin,dashboard);
        }
        await center.locator('summary').first().click();
        await page.screenshot({path:join(output,'insights.png'),fullPage:true});
        await page.setViewportSize({width:390,height:844});
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
        await page.selectOption('#list','vite-ai/test');
        assert.equal(await center.innerText(),'');
        await page.selectOption('#list','vite-ai/production');
        await page.setViewportSize({width:1280,height:850});
      }
      await navigate('diagnostics');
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
      await navigate('diagnostics');
      await panel.getByText(/2 \/ 2000 点/).waitFor();
      if(dashboard||/e0(3[78]|4[12789])$/.test(release.version)) {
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
      await navigate('diagnostics');
      await panel.getByText(/暂无可见计划/).waitFor();
      await page.evaluate(()=>window.resumeTest());
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>resolve())));
      assert.doesNotMatch(await panel.innerText(),/2000 点|approval_delivery/);
      await page.setViewportSize({width:1280,height:960});
      await page.selectOption('#list','vite-ai/test');
    }
    const open=async()=>{
      await navigate('resources');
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
    await navigate('resources');
    await page.waitForFunction(()=>window.captured===200);
    await page.selectOption('#list','vite-ai/production');
    await page.evaluate(()=>window.release());
    await page.locator('#overview .summary').waitFor();
    await checkFooter();
    if(release) {
      assert.match(await page.locator('.score strong').innerText(),/7\s*\/\s*12/);
      if(dashboard){
        await page.click('.counter.unknown');
        await page.locator('.service .beats i').first().waitFor();
        assert.equal(await page.locator('.service .beats i').count(),180);
      }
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
