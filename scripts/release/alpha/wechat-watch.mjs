// Observe ordinary authenticated product-page responses. No cookie export, login scripting,
// API polling, screenshots, raw payload storage or sender credentials in the browser.
import assert from 'node:assert/strict';
import {point,record,pairFirst,reconcile,trialMs} from './wechat-flow.mjs';
import {candidate} from './round.mjs';

export const site='https://mily.midimily.com:8447';
const business='vite-ai/production';
const endpoint=site+'/monitor/api/businesses/'+business+'/resources';

export async function visible(page,response,grant,release=candidate){
  assert(response.url()===endpoint&&response.status()===200&&response.request().method()==='GET'&&
    response.frame()===page.mainFrame()&&page.url()===site+'/');
  const p=point(await response.json(),grant,Date.now());
  assert.equal(await page.locator('#list').inputValue(),business);
  assert.equal(await page.locator('footer.build code').textContent(),release);
  const card=page.locator('#business-metrics article');
  await card.getByText('公众号执行队列',{exact:true}).waitFor({timeout:5000});
  assert.equal(await card.count(),1);
  if(p){
    const received=new Date(p.receivedAt).toLocaleString('zh-CN',{hour12:false,month:'2-digit',
      day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});
    for(const text of ['接收 '+received,'部分有效',...p.reading])
      await card.getByText(text,{exact:true}).waitFor({timeout:5000});
  }
  assert.equal(await page.locator('#list').inputValue(),business);
  return p;
}

export async function observe(page,grant,readStatus,stopAndRead,onDisplay=()=>{}){
  assert.equal(grant.expiresAt-grant.issuedAt,trialMs);
  const points=[];
  const until=grant.expiresAt-120000; // Leave time for the native stop and its SSH login.
  let first,stopping=false;
  try{
    const left=()=>{const ms=until-Date.now();assert(ms>0);return ms;};
    console.log('请在新窗口登录 mily-os，保持产品总览打开。只观察现有页面刷新。');
    await page.goto(site,{timeout:Math.min(left(),30000)});
    const response=()=>page.waitForResponse(r=>r.url()===endpoint,{timeout:Math.min(left(),85000)});
    // The fresh session selects production at login. Do not cancel an in-flight first read.
    const login=Math.min(left(),120000);
    let [reply]=await Promise.all([
      page.waitForResponse(r=>r.url()===endpoint,{timeout:login}),
      page.locator('#businesses').waitFor({timeout:login}).then(async()=>{
        if(await page.locator('#list').inputValue()!==business)await page.selectOption('#list',business);
      })
    ]);
    let prompted=false;
    while(points.length<3){
      const p=await visible(page,reply,grant);
      if(!prompted&&!p){
        assert(left()>12*60000);
        console.log('已确认生产计划和页面。请在 vite-ai 原生终端执行 /usr/sbin/viteai-e039 enable 并现场确认。');
        onDisplay(0);
        prompted=true;
      }
      assert(prompted);
      if(record(points,p)){
        console.log('mily-os 产品总览 · 公众号队列已展示 '+points.length+'/3 · 部分有效');
        if(points.length===1){
          console.log('核对 vite-ai 首次发送序号。');
          first=pairFirst(readStatus(),p,grant.expiresAt);
        }
        onDisplay(points.length);
      }
      if(points.length<3)reply=await response();
    }
    stopping=true;
    return reconcile(points,first,stopAndRead(),grant.expiresAt);
  }finally{
    // The maintainer explicitly preauthorizes stopping this trial on completion or error.
    if(!stopping)stopAndRead();
  }
}
