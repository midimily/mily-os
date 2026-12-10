import assert from 'node:assert/strict';
import { COOKIE } from './policy.mjs';

export async function allLogoutBrowserChecks(ctx, gateway, {page,create,workshopLogin,monitorLogin}) {
  const { origin, raw }=gateway;
  const confirm = async target => {
    await target.getByRole('button',{name:'退出全部设备',exact:true}).click();
    await target.getByRole('button',{name:'确认退出全部设备',exact:true}).click();
  };
  await ctx.test('chrome-all-device-confirmation-cancel-and-success-invalidate-two-real-logins',async()=>{
    const credential=await workshopLogin(page), cookie=await monitorLogin(page);
    const second=await create(), secondCredential=await workshopLogin(second), secondCookie=await monitorLogin(second);
    await page.getByRole('button',{name:'退出全部设备',exact:true}).click();
    await page.getByRole('button',{name:'取消',exact:true}).click();
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('mily.logoutAllPending')),null);
    assert.equal((await raw('/monitor/api/session',{token:cookie.value})).status,200);
    await confirm(page); await page.getByText('全部设备已退出，请重新登录。',{exact:true}).waitFor();
    for(const token of [cookie.value,secondCookie.value]) assert.equal((await raw('/monitor/api/session',{token})).status,401);
    for(const token of [credential,secondCredential]) await ctx.refused(()=>ctx.open().authenticate(token).whoami(),/invalid session token/);
    assert.equal(await page.evaluate(()=>localStorage.getItem('authToken')),null);
    await second.reload(); await second.getByText('监控尚未登录或会话已失效',{exact:true}).waitFor();
    await page.screenshot({path:'all-devices-ended.png'}); await second.close();
  });
  await ctx.test('chrome-all-device-network-failure-remains-unconfirmed-on-refresh-and-retries-same-request',async()=>{
    await workshopLogin(page); const cookie=await monitorLogin(page); let fail=true;
    await page.route('**/monitor/api/logout-all',route=>fail?route.abort('failed'):route.continue());
    try {
      await confirm(page); await page.getByRole('button',{name:'重试并查询退出结果',exact:true}).waitFor();
      const before=await page.evaluate(()=>sessionStorage.getItem('mily.logoutAllPending')); assert.ok(before);
      assert.equal((await raw('/monitor/api/session',{token:cookie.value})).status,200);
      await page.reload(); await page.getByRole('button',{name:'重试并查询退出结果',exact:true}).waitFor();
      assert.equal(await page.evaluate(()=>sessionStorage.getItem('mily.logoutAllPending')),before);
      assert.equal(await page.locator('#businesses').isVisible(),false);
      await page.screenshot({path:'all-devices-unconfirmed.png'});
      fail=false; await page.getByRole('button',{name:'重试并查询退出结果',exact:true}).click();
      await page.getByText('全部设备已退出，请重新登录。',{exact:true}).waitFor();
      assert.equal((await raw('/monitor/api/session',{token:cookie.value})).status,401);
    } finally {await page.unroute('**/monitor/api/logout-all');}
  });
  await ctx.test('chrome-late-all-device-ack-does-not-clear-new-workshop-token-or-monitor-cookie',async()=>{
    await workshopLogin(page); const cookie=await monitorLogin(page);
    let release,signal,held=false;
    const ready=new Promise(resolve=>{signal=resolve});
    await page.route('**/monitor/api/logout-all',async route=>{
      if(route.request().method()!=='GET'||held)return route.continue();
      const headers=await route.request().allHeaders();
      const result=await raw('/monitor/api/logout-all',{token:cookie.value,headers:{'x-mily-logout-id':headers['x-mily-logout-id']}});
      if(result.status!==200)return route.continue();
      assert.equal(JSON.parse(result.text).status,'complete');held=true;
      await new Promise(resolve=>{release=resolve;signal()});
      ctx.report.allDeviceDelayedAck={status:result.status,actualReceipt:true};
      return route.fulfill({status:result.status,contentType:'application/json',body:result.text});
    });
    let second;
    try {
      await confirm(page);
      let timer;
      try {await Promise.race([ready,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('completion response not captured')),7000)})]);}
      finally {clearTimeout(timer);}
      second=await page.context().newPage();second.setDefaultTimeout(12000);
      // The original workbench reports a rejected saved credential before its next fresh login screen.
      await second.goto(origin);
      await second.getByText(/^Authentication error:/).or(second.getByLabel('Username',{exact:true})).first().waitFor();
      assert.equal(await second.evaluate(()=>localStorage.getItem('authToken')),null);
      const freshCredential=await workshopLogin(second), freshCookie=await monitorLogin(second);
      release(); await page.waitForFunction(()=>!document.getElementById('refresh').disabled);
      await page.getByText('已连接监控会话',{exact:true}).waitFor();
      assert.equal(await page.evaluate(()=>localStorage.getItem('authToken')),freshCredential);
      assert.equal((await page.context().cookies(origin)).find(value=>value.name===COOKIE).value,freshCookie.value);
      assert.equal((await raw('/monitor/api/session',{token:freshCookie.value})).status,200);
      assert.equal((await ctx.open().authenticate(freshCredential).whoami()).id,'alice');
    } finally {release?.();await page.unroute('**/monitor/api/logout-all');await second?.close();}
  });
}
