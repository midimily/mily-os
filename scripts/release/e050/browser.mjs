// Exercise the compiled client in a private browser context. No real host or credentials.
import assert from 'node:assert/strict';
import {readFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {preview} from './preview.mjs';
import {createRequire} from 'node:module';
import {readJson,root} from '../../lib/foundation.mjs';
import {frontend} from '../e033f/build.mjs';
import {releaseMetadata,stampPage} from '../web-version.mjs';
import {fixture} from './fixtures.mjs';

const output=join(root,'.local/e050');
mkdirSync(output,{recursive:true});
const checkout=readJson('.local/p0/alpha-build.json').checkout;
const {build}=createRequire(join(checkout,'packages/workshop-backend/package.json'))('esbuild');
const app=await build({absWorkingDir:root,entryPoints:['p0/alpha/app.js'],bundle:true,write:false,
  format:'esm',target:'es2022',alias:{'p0-password':join(checkout,'packages/workshop-frontend/src/passwordHash.ts')}});
const read=f=>readFileSync(join(root,'p0/alpha',f),'utf8');
const meta=releaseMetadata({version:'0.1.0-alpha.1-test.e050',preview:true});
const html=stampPage(read('index.html'),meta).replace('>ALPHA<','>预览<').replace('米立 AI · 0.1','米立 AI · 模拟数据 · 0.1');
const assets={'/':['text/html',html],'/app.js':['application/javascript',app.outputFiles[0].text],'/style.css':['text/css',read('style.css')]};
const demo=join(output,'preview.html');
await preview(build,html,read('style.css'),demo);
const origin='https://mily-os.invalid';
const browser=await frontend('playwright').chromium.launch({channel:'chrome',headless:true,
  args:['--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND']});
try{
  const page=await browser.newPage({locale:'zh-CN',timezoneId:'Asia/Shanghai',viewport:{width:1440,height:960}});
  page.setDefaultTimeout(5000);
  const errors=[];
  let scenario='live';
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
  await page.route('**/*',async route=>{
    const r=route.request(),url=new URL(r.url());
    if(url.origin!==origin||r.method()!=='GET'){errors.push('unexpected request');return route.abort();}
    const asset=assets[url.pathname];
    if(asset)return route.fulfill({contentType:asset[0]+'; charset=utf-8',body:asset[1],headers:{
      'Content-Security-Policy':"default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"}});
    if(!url.pathname.startsWith('/monitor/api/'))return route.abort();
    const data=fixture(url.pathname.slice('/monitor/api/'.length));
    if(url.pathname.endsWith('/diagnostics')&&data.platform.robot){
      if(scenario==='empty')Object.assign(data.platform.robot,{quality:'no_samples',value:null});
      if(scenario==='miss')data.platform.robot={quality:'missing',value:null};
      if(scenario==='denied')return route.fulfill({status:403,body:'{}'});
      if(scenario==='timeout')data.authorizationExpiresAt=data.evaluatedAt+3000;
    }
    return route.fulfill({json:data});
  });
  const shot=name=>page.screenshot({path:join(output,name+'.png'),fullPage:true});
  const fit=async label=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,label+' overflow');
  const open=async(id,target)=>{
    if(!await page.isVisible('#'+id))await page.click('#more');
    await page.click('#'+id);
    await page.locator(target).first().waitFor();
    assert.equal(await page.getAttribute('#'+id,'aria-pressed'),'true');
  };
  const loaded=async()=>{
    await page.locator('.beats i').first().waitFor();
    await page.locator('#robot .business-reading').waitFor();
    await page.locator('#business-metrics .business-reading').waitFor();
  };
  const views={insights:'.cycle',diagnostics:'.diag-stream',host:'#checks details',application:'#checks details',
    trends:'.trend-plot',resources:'#resource-robot .resource-card',usage:'.usage-stats',rollout:'.roll-head',synthetic:'#checks details'};
  await page.goto(origin);
  await loaded();
  for(const width of [1440,1024,820,390,320]){
    await page.setViewportSize({width,height:width<820?844:960});
    await fit('overview '+width);
    if(width===1440||width===390)await shot(width===1440?'desktop':'mobile');
    await page.click('#account summary');
    await page.locator('#change-password').waitFor();
    await page.keyboard.press('Escape');
    assert(!await page.isVisible('#change-password'));
    await page.click('#account summary');
    await page.click('#change-password');
    assert(await page.isVisible('#password-dialog'));
    await page.click('#password-cancel');
    assert(!await page.isVisible('#password-dialog'));
    for(const [id,selector] of Object.entries(views)){
      await open(id,selector);
      await fit(id+' '+width);
      if(width===1440)await shot(id);
    }
    await open('product','.score');
    await loaded();
  }
  await page.setViewportSize({width:1400,height:900});
  const live=page.locator('[data-history="live"]');
  assert.equal(await live.locator('i').count(),60);
  assert.equal(await live.locator('i.gap').count(),4);
  assert.equal(await live.locator('i.down').count(),1);
  await live.press('Home');
  assert.equal(await live.getAttribute('aria-valuenow'),'1');
  await live.press('ArrowRight');
  assert.equal(await live.getAttribute('aria-valuenow'),'2');
  await live.locator('i.down').hover();
  assert.match(await live.getAttribute('aria-valuetext'),/含失败/);
  await page.click('.counter.unknown');
  assert.equal(await page.locator('#status-list button').count(),5);
  await page.locator('#status-list button').last().click();
  assert(await page.isVisible('#evidence-task[open]'));
  await page.click('.service .link');
  await page.locator('.trend-plot').first().waitFor();
  assert.equal(await page.innerText('.trend-toolbar option:checked'),'主服务');
  await open('product','#business-metrics .metric-name');
  await page.click('#business-metrics .metric-name');
  await page.locator('#resource-panel details summary:focus').waitFor();
  await open('product','#robot .metric-name');
  await page.click('#robot .metric-name');
  await page.locator('#resource-robot details summary:focus').waitFor();
  assert.match(await page.innerText('#resource-robot .ratio-summary'),/85.00%/);
  await page.selectOption('#list','vite-ai/test');
  await page.locator('#business-metrics article:nth-child(4)').waitFor();
  assert.equal(await page.locator('#robot,#resource-robot').allTextContents().then(t=>t.join('')),'');
  assert(!await page.isVisible('#usage'));
  assert.equal(await page.locator('.beats i').count(),0);
  assert.doesNotMatch(await page.innerText('#dashboard'),/企微机器人|viteai-product/);
  await shot('test');
  scenario='empty';
  await page.selectOption('#list','vite-ai/production');
  await loaded();
  assert.match(await page.innerText('#robot'),/零样本/);
  assert.doesNotMatch(await page.innerText('#robot'),/%/);
  await shot('zero');
  scenario='miss';
  await open('resources','#resource-robot p');
  assert.match(await page.innerText('#resource-robot'),/等待首报/);
  await page.clock.install();
  scenario='timeout';
  await open('product','#robot .business-reading');
  assert.match(await page.innerText('#robot'),/85.00%/);
  scenario='denied';
  await page.clock.fastForward(3500);
  await page.locator('#businesses').waitFor({state:'hidden'});
  assert.doesNotMatch(await page.textContent('#dashboard'),/85.00%|积压 2/);
  const offline=await browser.newPage({viewport:{width:390,height:844}});
  offline.on('pageerror',e=>errors.push(e.message));
  await offline.route(/^https?:/,r=>{errors.push('network');return r.abort();});
  await offline.goto(pathToFileURL(demo).href);
  await offline.locator('#robot .business-reading').waitFor({timeout:4000});
  await offline.click('#trends');
  await offline.locator('.trend-plot').first().waitFor({timeout:4000});
  assert.deepEqual(errors,[]);
  console.log('E050 · 5 widths × 10 views, navigation, scopes, expiry, empty samples and offline preview passed.');
}finally{await browser.close();}
