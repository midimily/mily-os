// Only called by the disposable loopback harness. No production grants, tokens or samples.
import assert from 'node:assert/strict';
import {verifyRobot} from './audit-view.mjs';

export async function exerciseRobotCard(page,origin,dashboard=false){
  const path=origin+'/monitor/api/businesses/vite-ai/production/diagnostics';
  const card=page.locator('#diagnostic-panel > section.card').first();
  const end=Math.floor(Date.now()/300000)*300000;
  const cases=[
    ['partial',{total:4,failed:1,unknown:2,ratio:.25,windowEnd:end}],
    ['expired',null],['fresh',{total:3,failed:0,unknown:0,ratio:1,windowEnd:end}],
    ['no_samples',null]
  ];
  const results=[];
  // Reuse the actual local diagnostics, swapping only the isolated display fixtures.
  const base=await page.evaluate(async path=>{
    const response=await fetch(path,{headers:{'x-mily-request':'monitor'}});
    if(!response.ok)throw Error('local diagnostics unavailable');
    return response.json();
  },path);
  assert.deepEqual(base.scope,{businessId:'vite-ai',environment:'production'});
  assert(!base.platform.robot);
  for(const [quality,value] of cases){
    const old=quality==='expired'?end-1200000:end;
    const robot={template:'ratio.v1',definitionVersion:'1.0.0',dimensions:{},definitionId:'bot_delivery',resourceKey:'wecom-bot-notify',quality,value,
      receivedAt:old,expiresAt:old+900000};
    const analysis=quality==='no_samples'?{state:'ranked',at:end,expiresAt:end+900000,priority:['bot_empty']}:null;
    const json={...base,platform:{...base.platform,analysis,robot}};
    if(dashboard){
      // Only this isolated session has a synthetic plan. Restore the unmodified reader on refresh.
      const url=origin+'/monitor/api/businesses';
      const list=await page.evaluate(async url=>(await fetch(url,{headers:{'x-mily-request':'monitor'}})).json(),url);
      const prod=list.businesses.find(x=>x.id==='vite-ai'&&x.environment==='production');
      assert.equal(prod.platformUsage,true);
      prod.resourceMetrics=true;
      await page.route(url,route=>route.fulfill({json:list}),{times:1});
      json.extension={planRevision:'d'.repeat(64),series:[],authorizationExpiresAt:base.authorizationExpiresAt};
    }
    await page.route(path,route=>route.fulfill({json}),{times:1});
    await page.locator('#refresh').click();
    const displayed=await verifyRobot(card,robot,!!analysis);
    if(value)assert.equal(displayed.sent,quality==='partial'?1:3);
    else assert.equal(displayed,undefined);
    for(const width of [390,1280]){
      await page.setViewportSize({width,height:844});
      assert(await card.evaluate(el=>el.scrollWidth<=el.clientWidth&&el.getBoundingClientRect().right<=innerWidth));
    }
    results.push(quality);
  }
  await page.locator('#refresh').click();
  await card.getByText(dashboard?'本地检查':'智能诊断中心').waitFor();
  assert(!(await card.innerText()).includes('企微机器人自动通知'));
  console.log(JSON.stringify({isolatedE049Display:results,viewports:[390,1280]}));
}
