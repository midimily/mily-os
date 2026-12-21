// Smoke-test a file-only report on a desktop and a narrow phone viewport.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {root} from '../../lib/foundation.mjs';
import {frontend} from '../e033f/build.mjs';

const dir=join(root,'.local/e046');
const {chromium}=frontend('playwright');
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--host-resolver-rules=MAP * ~NOTFOUND']});
try{
  for(const width of [1280,375]){
    const tab=await browser.newPage({viewport:{width,height:900},offline:true});
    const other=[];
    const url=pathToFileURL(join(dir,'alpha.html')).href;
    tab.on('request',req=>{if(req.url()!==url)other.push(req.url());});
    await tab.goto(url);
    assert.equal(await tab.locator('script,iframe,button,form,a').count(),0);
    assert.equal(await tab.locator('article').count(),4);
    assert.match(await tab.locator('label').innerText(),/HOLD/);
    assert(await tab.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await tab.screenshot({path:join(dir,'preview-'+width+'.png'),fullPage:true});
    assert.equal(other.length,0);
    console.log(width,'px · 4 组证据，未发起外部请求，无横向溢出。');
    await tab.close();
  }
}finally{await browser.close();}
