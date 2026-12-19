import assert from 'node:assert/strict';
import {join} from 'node:path';
import {summarizeUsage} from '../../../p0/platform/usage.mjs';

export async function checkUsage(page,output) {
  const endpoint='**/monitor/api/platform/ai-usage',tab=page.locator('#usage'),panel=page.locator('#usage-panel');
  await tab.click();
  await panel.getByText(/账本暂不可用/).waitFor();
  const now=Date.now();
  const report=summarizeUsage({format:1,asOf:now,pending:false,rows:[{
    day:new Date(now).toISOString().slice(0,10),model:'gpt-5.4-mini-2026-03-17',
    calls:1,held:0,input:202,output:65,settled:444000,reserved:0
  }]},now);
  // The macOS test server cannot access the Linux /run projection. Inject only
  // this one test response here. linux.py exercises the real on-disk API.
  await page.route(endpoint,route=>route.fulfill({json:report}));
  await tab.click();
  await panel.getByText('$9.999556',{exact:true}).waitFor();
  assert.match(await panel.innerText(),/输入 202 · 输出 65/);
  assert.match(await panel.innerText(),/\$0\.000444/);
  await page.screenshot({path:join(output,'usage.png'),fullPage:true});
  await panel.getByText('上月',{exact:true}).click();
  await panel.getByText(/当月尚无调用记录/).first().waitFor();
  assert.doesNotMatch(await panel.innerText(),/gpt-5/);
  await panel.getByText('本月',{exact:true}).click();
  await page.setViewportSize({width:390,height:844});
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
  await page.screenshot({path:join(output,'usage-mobile.png'),fullPage:true});
  await page.selectOption('#list','vite-ai/test');
  assert(await tab.isHidden());
  assert.equal(await panel.textContent(),'');
  await page.setViewportSize({width:1280,height:850});
  await page.unroute(endpoint);
  await page.selectOption('#list','vite-ai/production');
}
