import assert from 'node:assert/strict';
import {createHash,X509Certificate} from 'node:crypto';
import {mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pair,sample} from './fixture.mjs';
import {manifest,prepareSender,exerciseSender,debSha} from './v17.mjs';
import {matchReceipt} from '../../../tools/monitoring-kit/exchange.mjs';
import {buildApp,frontend} from '../e033f/build.mjs';
import {releaseMetadata,stampPage} from '../web-version.mjs';
import {root} from '../../lib/foundation.mjs';

export async function build(dir) {
  const firstDir=process.argv[3]==='--e045-first'?dir:undefined;
  const dual=Boolean(firstDir)||process.argv[3]==='--e045-dual';
  const packaged=dual||process.argv[3]==='--v17-deb';
  const sender=packaged||process.argv[3]==='--v17'?prepareSender(dir,packaged):null;
  const fixture=await pair(dir,packaged?undefined:sender?manifest:process.argv[3],firstDir?1800000:undefined),app=join(dir,'loopback-app');
  const release=await buildApp(app,fixture.testKey,dual?{productionKey:fixture.owner.pem}:{labProductionKey:fixture.owner.pem});
  assert.equal(release.webBuild.environment,dual?'dual':'e039-loopback');
  const metadata=releaseMetadata({version:'0.1.0-alpha.1-test.'+(dual?'e045':'e039'),build:release.buildId,mode:'loopback'});
  const index=join(app,'index.html');
  const html=stampPage(readFileSync(index,'utf8'),metadata).replace('米立 AI <span class="alpha">ALPHA',
    '米立 AI <span class="alpha">隔离演练');
  writeFileSync(index,html);
  release.platformRelease=metadata;
  release.files['index.html']=createHash('sha256').update(html).digest('hex');
  writeFileSync(join(app,'release.json'),JSON.stringify(release,null,2)+'\n');
  return {...fixture,app,sender,packaged,dual,firstDir,releaseId:metadata.releaseId};
}

export async function exercise({context,call,start,stop,session,other,origin,ca,wire,v1}) {
  const {production:{collector:token,revision},destination,packaged}=context;
  let {testToken,testPlan}=context;
  const prod='/monitor/api/businesses/vite-ai/production/',test='/monitor/api/businesses/vite-ai/test/';
  const batch='/collector/v2/batches',plan='/v2/plans/active';
  await start();
  const prodPlan=await call(plan,200,{token});
  assert.equal(prodPlan.environment,'production');
  const readTest=()=>call(plan,200,{token:testToken});
  async function transition(previous,renew) {
    const oldToken=testToken;
    await stop();
    const next=context.change(previous,manifest,renew);
    assert.equal(next.todayUsed,renew?4:0);
    ({testToken,testPlan}=next);
    context.testRevision=next.testRevision;
    await start();
    await call(plan,401,{token:oldToken});
    const result=await readTest();
    assert.equal(matchReceipt(next.proposal,result).state,'active');
    assert.equal(result.plan_revision,testPlan);
    if(renew)assert.deepEqual(result,previous);
    return result;
  }
  let active=await readTest();
  assert.equal(active.environment,'test');
  if(packaged){
    assert.equal(active.revision,'1.1.0');
    active=await transition(active,false);
    assert.equal(active.revision,'1.2.0');
  }
  const body=context.firstDir?await (await import('../e045/https-first.mjs')).submitFirst(context,prodPlan):sample(revision);
  const extended=context.testRevision==='1.2.0';
  await call(batch,409,{token:testToken,body});
  if(!context.firstDir)assert.equal((await call(batch,200,{token,body})).status,'stored');
  if(context.sender){
    await exerciseSender(context.sender,active,readTest,async(packet,first)=>{
      if(first)await call(batch,409,{token,body:packet});
      else if(!packaged){await stop();await start();}
      const receipt=await call(batch,200,{token:testToken,body:packet});
      // Lose the ACK after commit. Restart on a verified copy, rotating both
      // test credentials, then let the real queue re-read its unchanged plan.
      if(first&&packaged)await transition(active,true);
      return receipt;
    });
  }else{
    const lab=wire('batch');
    lab.plan_revision=testPlan;
    const [t,r]=lab.events.map(e=>e.sample);
    t.observed_at=t.last_heartbeat_at=r.observed_at=r.window_end=Date.now();
    r.window_start=r.window_end-900000;
    if(extended){
      const extra=sample(testPlan).events[0];
      extra.sample.backlog=17;
      lab.events.push(extra,{...extra,definition_id:'moment_execution',resource_key:'moment-execution',
        sample:{...extra.sample,task_key:'moment-execution',backlog:1,last_heartbeat_at:null}});
    }
    await call(batch,409,{token,body:lab});
    assert.equal((await call(batch,200,{token:testToken,body:lab})).status,'stored');
  }
  await call(prod+'resources',403,{session:other});
  await stop(); await start();
  assert.equal((await call(batch,200,{token,body})).status,'duplicate');
  const diag=await call(prod+'diagnostics',200,{session});
  assert.equal(diag.coverage.fresh,7);
  assert.equal(diag.extension.utcPoints.used,1);
  const testReport=(await call(test+'diagnostics',200,{session})).extension;
  assert.equal(testReport.utcPoints.used,extended?4:2);
  if(extended){
    assert.equal(testReport.plan.dailyPoints,1968);
    assert.equal((await call(test+'resources',200,{session})).checks.find(x=>x.definitionId==='wechat_execution').value.backlog,17);
  }
  for(const range of ['1h','24h','7d']){
    const p=await call(prod+'trends/'+range,200,{session});
    assert.equal(p.groups.length,4);
    if(extended){
      const labView=await call(test+'trends/'+range,200,{session});
      const group=labView.groups.find(g=>g.label.includes('wechat-execution'));
      assert.equal(group.series[2].points.filter(Boolean)[0].value,17);
    }
    assert.equal(p.groups[3].series[2].points.filter(Boolean)[0].value,2);
    assert.equal((await call(prod+'trends/'+range,200,{session:other})).groups.length,3);
  }
  const spki=createHash('sha256').update(new X509Certificate(ca).publicKey.export({type:'spki',format:'der'})).digest('base64');
  const browser=await frontend('playwright').chromium.launch({channel:'chrome',headless:true,args:['--no-proxy-server',
    '--host-resolver-rules=MAP mily.midimily.com 127.0.0.1, MAP * ~NOTFOUND','--ignore-certificate-errors-spki-list='+spki]});
  const out=join(root,context.dual?'.local/e045':'.local/e039');
  mkdirSync(out,{recursive:true});
  try{
    const ctx=await browser.newContext({viewport:{width:1280,height:850},locale:'zh-CN'});
    const page=await ctx.newPage(),errors=[];
    page.setDefaultTimeout(8000);
    page.on('pageerror',e=>errors.push(e.message));
    async function login(value){
      await ctx.addCookies([{name:'__Host-mily_monitor',url:origin,value,secure:true,httpOnly:true,sameSite:'Strict'}]);
      await page.goto(origin);
      await page.locator('#businesses').waitFor();
      await page.selectOption('#list','vite-ai/production');
    }
    await login(other);
    assert(await page.locator('#resources').isHidden());
    const preview=page.locator('#business-metrics');
    assert(await preview.isHidden());
    if(context.firstDir){
      await page.click('#rollout');
      await page.locator('.roll-head').waitFor();
      assert.doesNotMatch(await page.locator('#diagnostic-panel').innerText(),/公众号执行队列|审批提醒|1\.0\.0/);
    }
    await login(session);
    if(context.firstDir){
      const progress=page.locator('#diagnostic-panel');
      await page.click('#rollout');
      await progress.getByText('公众号执行队列',{exact:true}).waitFor();
      assert.match(await progress.innerText(),/1\.0\.0/);
      assert.match(await progress.innerText(),/部分有效/);
      for(const label of ['vite-ai · 发送','mily-os · 接收','本轮授权到期','剩余点数'])assert((await progress.innerText()).includes(label));
      assert.doesNotMatch(await progress.innerText(),/审批提醒|朋友圈|undefined/);
      await page.screenshot({path:join(out,'rollout-desktop.png'),fullPage:true});
      await page.setViewportSize({width:390,height:844});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await page.setViewportSize({width:390,height:await page.evaluate(()=>document.documentElement.scrollHeight)});
      await page.evaluate(()=>window.scrollTo(0,0));
      await page.screenshot({path:join(out,'rollout-mobile.png')});
      await page.setViewportSize({width:390,height:844});
      await page.selectOption('#list','vite-ai/test');
      await progress.getByText('审批提醒',{exact:true}).waitFor();
      assert.match(await progress.innerText(),/1\.2\.0/);
      assert.doesNotMatch(await progress.innerText(),/vite-ai \/ production/);
      await page.setViewportSize({width:1280,height:850});
      await page.selectOption('#list','vite-ai/production');
      await page.click('#product');
      assert.equal(await progress.textContent(),'');
    }
    await preview.getByText('公众号执行队列',{exact:true}).waitFor();
    assert.equal(await preview.locator('article').count(),1);
    assert.match(await preview.innerText(),/积压 2 条/);
    assert.doesNotMatch(await preview.innerText(),/审批提醒|朋友圈/);
    await page.selectOption('#list','vite-ai/test');
    await preview.getByText('审批提醒',{exact:true}).waitFor();
    assert.equal(await preview.locator('article').count(),extended?4:2);
    assert.doesNotMatch(await preview.innerText(),/积压 2 条/);
    if(packaged){
      await page.locator('#overview').getByText('基础检查 · 有效项',{exact:true}).waitFor();
      assert.match(await preview.innerText(),/85\.00%/);
      assert.match(await preview.innerText(),/积压 17 条/);
      assert.match(await preview.innerText(),/积压 1 条/);
      await page.screenshot({path:join(out,'business-four.png'),fullPage:true});
      await page.setViewportSize({width:390,height:844});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await page.setViewportSize({width:1280,height:850});
    }
    const display=context.firstDir?page.waitForResponse(r=>r.url()===origin+prod+'resources'):null;
    await page.selectOption('#list','vite-ai/production');
    await preview.getByText('公众号执行队列',{exact:true}).waitFor();
    if(display){
      const {visible}=await import('../alpha/wechat-watch.mjs');
      const projected=await visible(page,await display,context.production.grant.approval,context.releaseId);
      assert.equal(projected.observedAt,body.events[0].sample.observed_at);
      assert.equal(projected.reading[0],'积压 2 条');
      context.firstReceipt.productVisible=true;
    }
    if(context.dual)await page.screenshot({path:join(out,'overview-pilot.png'),fullPage:true});
    await preview.getByRole('button').click();
    assert(await preview.isHidden());
    assert.equal(await preview.textContent(),'');
    const panel=page.locator('#resource-panel');
    await panel.getByText('公众号执行队列',{exact:true}).waitFor();
    assert.match(await panel.innerText(),/部分有效/);
    assert.doesNotMatch(await panel.innerText(),/approval-notice/);
    await page.screenshot({path:join(out,'production.png'),fullPage:true});
    await page.setViewportSize({width:390,height:844});
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.screenshot({path:join(out,'mobile.png'),fullPage:true});
    await page.click('#diagnostics');
    const card=page.locator('.diag-plan');
    await card.waitFor();
    assert.match(await card.innerText(),/production/);
    await page.selectOption('#list','vite-ai/test');
    await page.click('#resources');
    await panel.locator('h3').first().waitFor();
    assert.match(await panel.innerText(),/approval-notice/);
    if(extended)assert.match(await panel.innerText(),/wechat-execution/);
    else assert.doesNotMatch(await panel.innerText(),/wechat-execution/);
    await page.selectOption('#list','vite-ai/production');
    await page.click('#resources');
    await panel.getByText('公众号执行队列',{exact:true}).waitFor();
    renameSync(join(destination,'activation.json'),join(destination,'inactive'));
    await page.click('#refresh');
    await page.locator('#resources').waitFor({state:'hidden'});
    assert.equal(await panel.innerText(),'');
    assert(await preview.isHidden());
    assert.equal(await preview.textContent(),'');
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
  await call(plan,403,{token});
  assert.equal((await call(prod+'diagnostics',200,{session})).extension,null);
  await call(test+'resources',200,{session});
  const host={...wire('host'),sequence:2,observed_at:Date.now()};
  assert.equal((await call('/collector/v1/host',200,{token:v1,body:host})).status,'stored');
  await stop();await start();
  await call(plan,401,{token});
  await call(plan,200,{token:testToken});
  assert.equal((await call(prod+'trends/1h',200,{session})).groups.length,3);
  console.log(JSON.stringify({exercise:context.dual?'E045':'E039',loopback:true,testRevision:context.testRevision,dual:true,desktop:true,mobile:true,
    ...(packaged?{debSha,change:'1.1.0->1.2.0',renewed:true,oldCredentialsRefused:true}:{}),
    sender:context.sender?'v1.7-test-recovered':'synthetic',shadow:context.sender?'local-only':'not_checked',
    firstReceipt:context.firstReceipt,restart:'duplicate',productionRevoked:true,v1:'stored',test:'active',productionReady:false}));
}
