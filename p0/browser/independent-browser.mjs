import assert from 'node:assert/strict';
import {seedSnapshot} from './independent-checks.mjs';
import {COOKIE} from './policy.mjs';
export async function independentBrowserChecks(ctx,gateway,{page,workshopLogin,monitorLogin,workshopPage,signOut}){
 const target=()=>page.locator('#list li').filter({hasText:'synthetic / test'}).getByRole('button',{name:'查看监控状态',exact:true});
 const path='/monitor/api/businesses/synthetic/test/monitoring';
 await ctx.test('chrome-independent-monitoring-clears-expired-and-failed-snapshots-with-explicit-synthetic-label',async()=>{
  seedSnapshot(1500);await target().click();await page.getByText('合成验证数据，不代表线上业务状态。',{exact:true}).waitFor();
  assert.match(await page.locator('#monitoring-summary').innerText(),/正常/);
  await page.getByText('快照已过期，当前状态未知。请重新查看监控状态。',{exact:true}).waitFor();
  assert.equal(await page.locator('#monitoring-summary').innerText(),'');
  seedSnapshot();await target().click();await page.getByText('合成验证数据，不代表线上业务状态。',{exact:true}).waitFor();
  await page.screenshot({path:'independent-monitoring-connected.png',fullPage:true});
  await page.route('**'+path,r=>r.abort('failed'));
  try{await target().click();await page.getByText('监控读取失败，当前状态未知。请重试。',{exact:true}).waitFor();assert.equal(await page.locator('#monitoring-checks').innerText(),'')}
  finally{await page.unroute('**'+path)}
 });
 await ctx.test('chrome-independent-monitoring-delayed-authorized-response-cannot-repaint-after-logout',async()=>{
  const cookie=(await page.context().cookies(gateway.origin)).find(x=>x.name===COOKIE),workshop=await workshopPage();let release,signal;
  const ready=new Promise(r=>{signal=r});
  await page.route('**'+path,async route=>{
   const response=await gateway.raw(path,{token:cookie.value});assert.equal(response.status,200);
   await new Promise(r=>{release=r;signal()});return route.fulfill({status:200,contentType:'application/json',body:response.text});
  });
  try{
   await target().click();let timer;try{await Promise.race([ready,new Promise((_,r)=>{timer=setTimeout(()=>r(new Error('snapshot not captured')),5000)})])}finally{clearTimeout(timer)}
   await signOut(workshop);await workshop.getByLabel('Username',{exact:true}).waitFor();await page.getByText('监控尚未登录或会话已失效',{exact:true}).waitFor();
   release();await page.waitForFunction(()=>!document.getElementById('refresh').disabled);assert.equal(await page.locator('#monitoring').isVisible(),false);
  }finally{release?.();await page.unroute('**'+path);await workshop.close()}
 });
 await ctx.test('chrome-independent-monitoring-remains-readable-with-workshop-process-stopped',async()=>{
  await workshopLogin(page);await monitorLogin(page);seedSnapshot(60000,'fail');await ctx.stopWorkshop();
  try{
   await page.reload();await page.getByText('已连接监控会话',{exact:true}).waitFor();await target().click();
   await page.getByText('合成验证数据，不代表线上业务状态。',{exact:true}).waitFor();assert.match(await page.locator('#monitoring-summary').innerText(),/不可用/);
   await page.screenshot({path:'independent-monitoring-workshop-down.png',fullPage:true});
  }finally{await gateway.restoreWorkshop()}
 });
}
