import assert from 'node:assert/strict';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {root} from '../../lib/foundation.mjs';
import {frontend} from '../e033f/build.mjs';

const dir=join(root,'.local/alpha');
const {chromium}=frontend('playwright');
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--host-resolver-rules=MAP * ~NOTFOUND']});
try{
  for(const width of [1280,390]){
    const tab=await browser.newPage({viewport:{width,height:900},offline:true});
    const url=pathToFileURL(join(dir,'progress.html')).href;
    const requests=[];
    tab.on('request',req=>requests.push(req.url()));
    await tab.goto(url);
    assert.equal(await tab.locator('script,iframe,form,a').count(),0);
    assert.equal(await tab.locator('.step').count(),4);
    assert.match(await tab.locator('body').innerText(),/HOLD/);
    await tab.screenshot({path:join(dir,'desktop-'+width+'.png'),fullPage:true});
    for(const detail of await tab.locator('summary').all())await detail.click();
    assert(await tab.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.doesNotMatch(await tab.locator('body').innerText(),/undefined|transaction|[a-f0-9]{32}/);
    assert.deepEqual(requests,[url]);
    await tab.close();
    console.log(width,'px · 步骤、折叠证据、隐私与无网络检查通过。');
  }
}finally{await browser.close();}
