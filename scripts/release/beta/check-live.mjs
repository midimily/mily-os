// Initial acceptance only. A disposable browser profile, no product or credential issuance.
import assert from 'node:assert/strict';
import {createHash,X509Certificate} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {root} from '../../lib/foundation.mjs';
const local=join(root,'.local/beta-invite');
const read=file=>readFileSync(join(local,file));
const build=JSON.parse(read('release.json'));
const pin=createHash('sha256').update(new X509Certificate(read('tls-cert.pem')).publicKey.export({type:'spki',format:'der'})).digest('base64');
const {chromium}=createRequire(join(root,'.local/p0/upstream/packages/workshop-frontend/package.json'))('playwright');
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--ignore-certificate-errors-spki-list='+pin]});
try{
  const page=await browser.newPage({acceptDownloads:true});
  page.setDefaultTimeout(20000);
  await page.goto('https://localhost:18447/');
  const probe=()=>page.evaluate(async()=> (await fetch('/monitor/api/agent.zip',{headers:{'X-Mily-Request':'monitor'}})).status);
  assert.equal(await probe(),401);
  await page.locator('#login-form').waitFor();
  const [user,password]=read('manager.txt').toString().trim().split('\n');
  assert.equal(user,'manager');
  await page.fill('#username',user);
  await page.fill('#password',password);
  await page.click('#login-form button');
  await page.locator('#welcome').waitFor();
  const liveId=await page.evaluate(async()=> (await (await fetch('/monitor/api/session',{headers:{'X-Mily-Request':'monitor'}})).json()).buildId);
  assert.equal(liveId,build.buildId);
  const [download]=await Promise.all([page.waitForEvent('download'),page.click('#welcome [data-agent]')]);
  const data=readFileSync(await download.path());
  assert.equal(createHash('sha256').update(data).digest('hex'),build.agentSha256);
  assert.ok(data.equals(readFileSync(join(root,'artifacts/beta-agent',download.suggestedFilename()))));
  for(const width of [1280,375]){
    await page.setViewportSize({width,height:810});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  await page.click('#account summary');
  await page.click('#logout');
  await page.locator('#login-form').waitFor();
  assert.equal(await probe(),401);
  console.log(JSON.stringify({build:liveId,login:true,agentBytes:data.length,agentSha256:build.agentSha256,guest:401,afterLogout:401,reported:false}));
}finally{await browser.close();}
