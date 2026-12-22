// Attended check in a temporary browser profile. Credentials are typed only into the site.
import assert from 'node:assert/strict';
import {writeFileSync,realpathSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import {root} from '../../lib/foundation.mjs';
import {frontend} from '../e033f/build.mjs';
import {site} from '../alpha/wechat-watch.mjs';
import {verifyRobot} from './audit-view.mjs';
import {cycleRelease,dashboardRelease} from '../alpha/round.mjs';

const business='vite-ai/production';
const endpoint=site+'/monitor/api/businesses/'+business+'/diagnostics';
let stage='启动浏览器',browser;
try{
  process.umask(0o077);
  const dir=join(root,'.local/e049');
  const st=lstatSync(dir);
  assert(realpathSync(dir)===dir&&st.isDirectory()&&st.uid===process.getuid()&&!(st.mode&0o022));
  browser=await frontend('playwright').chromium.launch({channel:'chrome',headless:false});
  const page=await browser.newPage({locale:'zh-CN',timezoneId:'Asia/Shanghai',viewport:{width:1380,height:990}});
  page.setDefaultTimeout(12000);
  stage='登录并选择生产业务';
  await page.goto(site+'/',{timeout:30000});
  await page.locator('#businesses').waitFor({state:'visible',timeout:180000});
  const list=page.locator('#list');
  if(await list.inputValue()!==business)await list.selectOption(business);
  assert.equal(page.url(),site+'/');
  const release=await page.locator('footer.build code').textContent();
  assert([cycleRelease,dashboardRelease].includes(release));
  stage='核对智能诊断';
  const [r]=await Promise.all([page.waitForResponse(r=>r.url()===endpoint&&r.request().method()==='GET'),
    page.locator('#insights').click()]);
  assert(r.status()===200&&r.frame()===page.mainFrame());
  const data=await r.json();
  assert(data.scope.businessId==='vite-ai'&&data.scope.environment==='production'&&
    Math.abs(data.evaluatedAt-Date.now())<90000&&data.authorizationExpiresAt>Date.now());
  const card=page.locator('#diagnostic-panel > section.card').first();
  await card.getByText('企微机器人自动通知',{exact:true}).waitFor();
  const p=data.platform.robot;
  const result={release,scope:business,evaluatedAt:data.evaluatedAt,
    quality:p?.quality??'absent',receivedAt:p?.receivedAt??null,expiresAt:p?.expiresAt??null,
    analysisAt:data.platform.analysis?.at??null,ranked:data.platform.analysis?.state==='ranked',
    baseline:data.coverage.fresh,total:data.coverage.applicable};
  result.value=await verifyRobot(card,p,result.ranked);
  if(['fresh','partial','no_samples'].includes(result.quality))assert(result.expiresAt>Date.now());
  assert(await list.inputValue()===business&&page.url()===site+'/'&&data.authorizationExpiresAt>Date.now());
  stage='保存脱敏结果';
  const name=join(dir,'page-'+data.evaluatedAt);
  writeFileSync(name+'.json',JSON.stringify(result),{flag:'wx',mode:0o600});
  console.log(JSON.stringify(result));
  const image=await card.screenshot({timeout:5000});
  if(await list.inputValue()===business&&page.url()===site+'/'&&data.authorizationExpiresAt>Date.now())
    writeFileSync(name+'.png',image,{flag:'wx',mode:0o600});
}catch{
  console.error('页面核对未全部完成 · '+stage);
  process.exitCode=2;
}finally{await browser?.close();}
