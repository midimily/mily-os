import assert from 'node:assert/strict';
import { COOKIE } from './policy.mjs';

export async function workspaceBrowserChecks(ctx,gateway,{page,workshopLogin,monitorLogin,workshopPage,signOut}) {
  const target=()=>page.locator('#workspace-list li').filter({hasText:ctx.workspaceId}).getByRole('button',{name:'查看绑定资料',exact:true});
  let credential,cookie;
  await ctx.test('chrome-workspace-shows-verified-business-and-hides-old-detail-on-network-failure',async()=>{
    credential=await workshopLogin(page);cookie=await monitorLogin(page);
    await target().click();await page.getByText('已验证 Workspace 业务范围',{exact:true}).waitFor();
    await page.getByText('P0 private workspace · P0 synthetic business · synthetic / test',{exact:true}).waitFor();
    await page.screenshot({path:'workspace-bound.png'});
    await page.route('**/monitor/api/workspaces/'+ctx.workspaceId,route=>route.abort('failed'));
    try {
      await target().click();await page.getByText('工作台验证暂不可用，尚未取得资料。',{exact:true}).waitFor();
      assert.equal(await page.locator('#workspace-detail').isVisible(),false);
      await page.getByText('尚未采集监控数据，健康状态未知。',{exact:true}).waitFor();
      await page.screenshot({path:'workspace-unavailable.png'});
    } finally {await page.unroute('**/monitor/api/workspaces/'+ctx.workspaceId)}
    await target().click();await page.getByText('已验证 Workspace 业务范围',{exact:true}).waitFor();
  });
  await ctx.test('chrome-workspace-response-obtained-before-logout-cannot-repaint-after-confirmation',async()=>{
    const workshop=await workshopPage();let release,signal;
    const ready=new Promise(resolve=>{signal=resolve});
    await page.route('**/monitor/api/workspaces/'+ctx.workspaceId,async route=>{
      const result=await gateway.raw('/monitor/api/workspaces/'+ctx.workspaceId,{token:cookie.value,headers:{authorization:'Bearer '+credential}});
      assert.equal(result.status,200);await new Promise(resolve=>{release=resolve;signal()});
      ctx.report.workspaceDelayedResponse={status:result.status,actualRead:true};
      return route.fulfill({status:result.status,contentType:'application/json',body:result.text});
    });
    try {
      await target().click();let timer;
      try {await Promise.race([ready,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('workspace response not captured')),5000)})])}finally{clearTimeout(timer)}
      await signOut(workshop);await workshop.getByLabel('Username',{exact:true}).waitFor();
      await page.getByText('监控尚未登录或会话已失效',{exact:true}).waitFor();
      release();await page.waitForFunction(()=>!document.getElementById('refresh').disabled);
      assert.equal(await page.locator('#workspace-detail').isVisible(),false);assert.equal(await page.locator('#workspaces').isVisible(),false);
      const current=(await page.context().cookies(gateway.origin)).find(value=>value.name===COOKIE);
      assert.equal((await gateway.raw('/monitor/api/session',{token:current.value})).status,401);
    } finally {release?.();await page.unroute('**/monitor/api/workspaces/'+ctx.workspaceId);await workshop.close()}
  });
}
