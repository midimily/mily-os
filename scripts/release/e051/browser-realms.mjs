// Serve the signed release files verbatim with synthetic API responses. No actual account or outbound DNS.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {frontend} from '../e033f/build.mjs';
import {root} from '../../lib/foundation.mjs';
import {fixture} from '../e050/fixtures.mjs';
import {verifyRelease} from '../../../p0/alpha/release.mjs';

const origin='https://mily-os.invalid';
const browser=await frontend('playwright').chromium.launch({channel:'chrome',headless:true,
  args:['--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND']});
async function check(edition,scope){
  const app=join(root,'artifacts',edition+'-platform',edition.toUpperCase(),'app');
  const release=verifyRelease(app);
  const errors=[],called=[];
  const subject=scope==='manager'?'manager':'operator';
  let signedIn=false;
  const page=await browser.newPage();
  page.setDefaultTimeout(7000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin){errors.push('unexpected network');return route.abort();}
    if(req.method()==='POST'&&url.pathname==='/monitor/api/login'&&!signedIn){
      const {username,passwordHash}=req.postDataJSON();
      if(username!==subject||!/^[a-f0-9]{64}$/.test(passwordHash)){
        errors.push('invalid login body');
        return route.fulfill({status:400,json:{}});
      }
      signedIn=true;
      return route.fulfill({json:{}});
    }
    if(req.method()!=='GET'){errors.push('unexpected method');return route.abort();}
    const mime={'/':'text/html','/app.js':'application/javascript','/style.css':'text/css'}[url.pathname];
    if(mime)return route.fulfill({contentType:mime+'; charset=utf-8',body:readFileSync(join(app,url.pathname==='/'?'index.html':url.pathname.slice(1)))});
    if(!url.pathname.startsWith('/monitor/api/'))return route.abort();
    const path=url.pathname.slice('/monitor/api/'.length);
    called.push(path);
    if(!signedIn)return route.fulfill({status:401,json:{}});
    if(path==='session')return route.fulfill({json:{subject,sessionRef:'fixture',
      buildId:scope==='manager'?'beta-invite-fixture':release.buildId}});
    if(scope==='manager'&&path==='intake')return route.fulfill({json:{products:[]}});
    if(path==='businesses'&&scope!=='operator')return route.fulfill({json:{businesses:[]}});
    try{return route.fulfill({json:fixture(path)});}
    catch{errors.push(path);return route.abort();}
  });
  try{
    await page.goto(origin);
    await page.fill('#username',subject);
    await page.fill('#password','only-for-offline-form-fixture');
    await page.click('#login-form button');
    if(edition==='e051'&&scope==='operator'){
      await page.getByText('监控服务暂不可用，请重试。',{exact:true}).waitFor();
      assert.ok(signedIn&&called.includes('businesses'));
      assert.deepEqual(errors,[]);
      assert.equal(await page.isVisible('#account'),false);
      console.log('REPRODUCED E051 original dashboard failure after valid session and businesses');
      return;
    }
    await page.locator('#account').waitFor();
    assert.equal(await page.textContent('#identity'),subject);
    assert.equal(await page.isVisible('#agent-kit'),false); // menu is closed
    assert.equal(await page.locator('#agent-kit').evaluate(n=>n.hidden),scope!=='manager');
    assert.equal(called.includes('intake'),scope==='manager');
    if(scope==='operator'){
      await page.locator('.beats i').first().waitFor();
      await page.locator('#robot .business-reading').waitFor();
      await page.locator('#business-metrics .business-reading').first().waitFor();
      assert.equal(await page.inputValue('#list'),'vite-ai/production');
      assert.equal(await page.isVisible('#welcome'),false);
      const refreshed=page.waitForResponse(origin+'/monitor/api/businesses');
      await page.click('#refresh');
      await refreshed;
      await page.locator('.beats i').first().waitFor();
      await page.reload();
      await page.locator('#business-metrics .business-reading').first().waitFor();
      assert.equal(await page.inputValue('#list'),'vite-ai/production');
      assert.equal(called.includes('intake'),false);
    }else if(scope==='manager'){
      await page.locator('#welcome').waitFor();
      assert.equal(await page.isVisible('#businesses'),false);
    }else{
      await page.getByText(/暂无可见产品/).waitFor();
      assert.equal(await page.isVisible('#welcome'),false);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS',edition,scope);
  }finally{await page.close();}
}
try{
  await check('e051','operator');
  for(const scope of ['operator','empty','manager'])await check('e052',scope);
}finally{await browser.close();}
