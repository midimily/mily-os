import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,copyFileSync,mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {Worker} from 'node:worker_threads';
import {once} from 'node:events';
import {buildKit} from './kit.mjs';
import {sha} from '../../tools/beta-kit/sdk.mjs';
import {verifyRelease} from '../../p0/alpha/release.mjs';
import {root} from '../lib/foundation.mjs';

export async function checkInvitation(ctx){
  let {instance}=ctx;
  const {release,file,example,read,save,operator,command,start,stop,api,list,passed,origin,
    checkPage,accounts,session,browser,webConsole}=ctx;
  const started=Date.now();
  const artifacts=join(root,'artifacts');
  mkdirSync(artifacts,{recursive:true});
  const previews=browser?mkdtempSync(join(artifacts,'beta-invitation-')):null;
  const buildHash=()=>sha(readFileSync(join(release.directory,'release.json')));
  const before=buildHash();
  const product={businessId:'demo-queue',environment:'test',name:'测试投递',subject:'operator',reviewer:'reviewer'};
  const host=JSON.parse(readFileSync(join(root,'docs/integration/wire/host.json')));
  save('other.json',{businessId:'demo-other',environment:'test',name:'对照产品',subject:'operator'});
  save('other-host.json',{businessId:'demo-other',environment:'test',id:'other-host',ttlMs:180000});
  operator('register',instance,file('other.json'));
  operator('host',instance,file('other-host.json'),file('other-key'));
  await api(list);
  const worker=new Worker(new URL('./continuity.mjs',import.meta.url),{workerData:{port:new URL(origin).port,
    caFile:file('tls-cert.pem'),credential:file('other-key'),sample:host}});
  let finished=false;
  try{
    assert.equal((await once(worker,'message'))[0],'ready');
    const kit=buildKit(file('candidate'));
    const catalog=example('manifest');
    save('product.json',product);
    const spec={...JSON.parse(readFileSync(example('policy'))),reviewer:'reviewer',kitKeySha256:kit.keySha256};
    save('invite.json',spec);
    operator('register',instance,file('product.json'));
    const status=()=>operator('status',instance,product.businessId,product.environment);
    const pause=(kind,epoch)=>operator('pause',instance,product.businessId,product.environment,kind,String(epoch),'maintenance');
    const resume=(kind,epoch)=>operator('resume',instance,product.businessId,product.environment,kind,String(epoch));
    const preview=operator('preview',instance,file('invite.json'),catalog,kit.directory);
    assert.equal(preview.invited,false);
    assert.equal(preview.dailyPoints,1536);
    assert.equal(status().invitation.state,'not_invited');
    const owner=session();
    const management='/monitor/api/intake';
    let manager,managerRef;
    const managed=(action='',body,expected=200)=>api(management+(action?'/demo-queue/test/'+action:''),
      {session:manager,ref:managerRef,body,expected});
    const current=async()=>(await managed()).products[0];
    const update=async(action,args={})=>managed(action,{guard:(await current()).guard,...args});
    const confirmAction=async(page,label)=>{
      await page.getByRole('dialog').getByText('确认'+label,{exact:true}).click();
      await page.getByRole('status').filter({hasText:'已完成'+label}).waitFor();
    };
    const panel='#intake-panel';
    const invitation=operator(webConsole?'prepare':'invite',instance,file('invite.json'),catalog,file('keys/owner.pem'),file('metrics-key'),kit.directory);
    assert.equal(status().invitation.expiresAt,invitation.expiresAt);
    passed('operator preflight verified catalog and kit without issuing an invitation');
    const base=list+'/demo-queue/test/',url=base+'developer';
    if(webConsole){
      assert.equal(invitation.invited,false);
      assert.equal(status().invitation.state,'prepared');
      assert.equal((await api(list)).businesses.find(b=>b.id==='demo-queue').developer,undefined);
      assert.throws(()=>operator('console-grant',instance,'demo-queue','test','reviewer'));
      await api('/monitor/api/login',{body:accounts[2],session:null});
      manager=session();
      managerRef=(await api('/monitor/api/session')).sessionRef;
      assert.deepEqual((await managed()).products,[]);
      operator('console-grant',instance,'demo-queue','test','manager');
      assert.deepEqual(await api(list),{businesses:[]});
      const data=await managed();
      assert.deepEqual(data.products.map(p=>p.businessId),['demo-queue']);
      assert.ok(!JSON.stringify(data).includes(read('metrics-key')));
      const {guard}=data.products[0];
      await api(management+'/demo-other/test/invite',{body:{guard},ref:managerRef,expected:404});
      await checkPage('scoped manager issues a prepared invitation',async page=>{
        await page.waitForSelector('.mi-layout');
        assert.equal(await page.isVisible('#picker'),false);
        await page.getByText('发放邀请',{exact:true}).click();
        await page.getByRole('dialog').getByText('取消').click();
        assert.equal(status().invitation.state,'prepared');
        await page.getByText('发放邀请',{exact:true}).click();
        await confirmAction(page,'发放邀请');
      },'manager');
      if(!browser)await update('invite');
      await managed('invite',{guard},409);
      assert.equal(status().invitation.state,'invited');
      passed('pre-signed release, limited operator role, no monitor read, other scope and replay refused');
    }
    const scoped=(path,options)=>api(path,{session:owner,...options});
    assert.equal((await scoped(list)).businesses.find(b=>b.id==='demo-queue').developer,true);
    const {sessionRef:ref}=await scoped('/monitor/api/session');
    const view=()=>scoped(url);
    const act=(action,body,expected=200)=>scoped(url+'/'+action,{body,ref,expected});
    await api('/monitor/api/login',{body:accounts[1],session:null});
    const reviewer=session(),reviewRef=(await api('/monitor/api/session')).sessionRef;
    const decide=(action,body,expected=200)=>api(url+'/'+action,{session:reviewer,ref:reviewRef,body,expected});
    if(!webConsole)await api('/monitor/api/login',{body:accounts[2],session:null});
    await api(url,{session:manager,expected:404});
    await api(url+'/files/verify.pem',{session:manager,expected:404});
    await api(url,{session:null,expected:401});
    await scoped(list+'/demo-queue/staging/developer',{expected:404});
    await scoped(list+'/demo-other/test/developer',{expected:404});
    const initial=await view();
    assert.equal(initial.role,'publisher');
    assert.equal(initial.active,null);
    assert.equal(initial.kit.files.length,15);
    assert.equal(JSON.stringify(initial).includes(read('metrics-key')),false);
    const task=['delivery_job'],both=[...task,'delivery_ratio'];
    const attempt={guard:initial.guard,selected:task};
    await scoped(url+'/preview',{body:attempt,expected:403});
    await decide('preview',attempt,403);
    await act('preview',{...attempt,selected:['private']},400);
    await act('preview',{...attempt,environment:'production'},400);
    await api('/v2/plans/active',{bearer:read('metrics-key'),expected:403});
    passed('live signed invitation, isolated session, role, environment and catalog boundaries');

    const bundle=initial.kit.files[0],download=url+'/files/'+bundle.name;
    const openPanel=async page=>{
      await page.selectOption('#list','demo-queue/test');
      await page.click('#developer');
      await page.locator('.dev-head').waitFor();
    };
    await checkPage('developer onboarding and preview',async page=>{
      await openPanel(page);
      assert.equal(await page.isVisible('#intake'),false);
      const [received]=await Promise.all([page.waitForEvent('download'),page.getByText(/下载完整套件/).click()]);
      await received.saveAs(file('download.zip'));
      for(const width of [1280,390,320]){
        await page.setViewportSize({width,height:840});
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        if(width===390)await page.screenshot({path:join(previews,'mobile.png'),fullPage:true});
      }
      await page.setViewportSize({width:1280,height:840});
      await page.locator('input[value="delivery_job"]').check();
      await page.getByText('预览变更').click();
      await page.getByText('提交复核',{exact:true}).click();
      await page.locator('.dev-tag').getByText('待复核').waitFor();
    });
    if(!browser)writeFileSync(file('download.zip'),await scoped(download,{binary:true}));
    assert.equal(sha(readFileSync(file('download.zip'))),bundle.sha256);
    const extracted=file('extracted');
    execFileSync('python3',['-I','-B','-m','zipfile','-e',file('download.zip'),extracted]);
    assert.equal(sha(readFileSync(extracted+'/trust/verify.pem')),kit.keySha256);
    assert.equal(sha(readFileSync(extracted+'/verify.mjs')),sha(readFileSync(join(root,'tools/beta-kit/verify.mjs'))));
    for(const entry of kit.packages){
      const actual=command(extracted+'/verify.mjs',extracted+'/release',extracted+'/trust/verify.pem',entry.role,kit.receiver,file(entry.role));
      assert.equal(actual.sha256,entry.sha256);
    }
    command(file('skill/scripts/starter.mjs'),'init','both','demo-queue','test',file('product'));
    assert.equal(command(file('product/verify.mjs')).reported,false);
    operator('host',instance,file('product/host.example.json'),file('host-key'));
    const manage=(...args)=>command(file('operator/manage.mjs'),...args);
    const send=state=>command(file('runtime/send.mjs'),'once',state);
    const common={receiver:kit.receiver,project_key:'demo-queue',environment:'test',origin,caFile:file('tls-cert.pem'),expires_at:invitation.expiresAt};
    const auth=name=>({credentialFile:file(name),collector_sha256:sha(read(name))});
    const h=file('host-state'),b=file('business-state');
    save('machine.json',{...common,kind:'host',installation_id:JSON.parse(read('product/host.example.json')).id,
      ...auth('host-key'),sourceFile:file('host-source'),manifestFile:null,manifest_sha256:null,plan_revision:null});
    save('host-source',{observed_at:Date.now(),values:host.values});
    manage('install',file('machine.json'),h);
    manage('enable',h);
    assert.equal(send(h).result,'stored');
    assert.equal((await scoped(base+'host')).checks.length,5);
    assert.ok((await view()).hosts[0].lastStoredAt);
    passed('downloaded five verified roles, clean project, live host enrollment and receipt');

    async function submit(selected){
      const {guard}=await view();
      const {preview}=await act('preview',{guard,selected});
      const body={guard,selected,hash:preview.hash};
      await act('submit',{...body,hash:'0'.repeat(64)},409);
      await act('submit',body);
      await act('submit',body,409);
      return preview;
    }
    async function review(action){
      const {guard,pending}=await api(url,{session:reviewer});
      const body={guard,hash:pending.hash};
      await act(action,body,403);
      await decide(action,body);
      await decide(action,body,409);
    }
    if(!browser)await submit(task);
    const reviewPanel=async label=>checkPage('review via product management · '+label,async page=>{
      await page.click('#intake');
      await page.waitForSelector('.mi-change');
      assert.equal(await page.locator('.mi-control').count(),0);
      if(label==='批准生效')await page.screenshot({path:join(previews,'approval.png'),fullPage:true});
      await page.locator(panel).getByText(label,{exact:true}).click();
      await confirmAction(page,label);
    },true);
    if(webConsole)await reviewPanel('批准生效');
    else await checkPage('independent reviewer',async page=>{
      await openPanel(page);
      assert.equal(await page.locator('#developer-panel input').count(),0);
      await page.getByText('批准生效',{exact:true}).click();
      await page.locator('.dev-tag').getByText('计划已生效').waitFor();
    },true);
    if(!browser)await review('approve');
    let bearer=read('metrics-key');
    const active=()=>api('/v2/plans/active',{bearer});
    const machinePlan=await active();
    assert.equal(machinePlan.revision,'1.0.0');
    async function bind(sequence){
      const latest=await view(),plan=latest.active;
      assert.equal((await active()).plan_revision,plan.plan);
      const dir='v'+sequence;
      mkdirSync(file(dir),{mode:0o700});
      const manifestFile=file(dir+'/manifest.json');
      writeFileSync(manifestFile,JSON.stringify(plan.manifest,null,2)+'\n',{mode:0o600,flag:'wx'});
      assert.equal(sha(readFileSync(manifestFile)),plan.hash);
      for(const d of plan.manifest.definitions)copyFileSync(file('product/'+d.sample),file(dir+'/'+d.sample));
      const now=Date.now(),job=JSON.parse(read('product/job.sample.json'));
      job.observed_at=job.last_heartbeat_at=now;
      const events=[{id:task[0],sample:job}];
      if(plan.selected.length===2){
        const ratio=JSON.parse(read('product/ratio.sample.json'));
        ratio.observed_at=ratio.window_end=now;ratio.window_start=now-900000;
        events.push({id:both[1],sample:ratio});
      }
      save(dir+'/summary.json',events);
      save(dir+'/config.json',{...common,kind:'business',installation_id:spec.installationId,...auth('metrics-key'),
        sourceFile:file(dir+'/summary.json'),manifestFile,manifest_sha256:plan.hash,plan_revision:plan.plan,
        ...(plan.base?{base_sha256:plan.base}:{})});
      manage(sequence===1?'install':'rebind',file(dir+'/config.json'),b);
      manage('enable',b);
      const sent=send(b);
      assert.equal(sent.result,'stored');
      assert.equal(sent.lastReceipt.sequence,sequence);
      manage('disable',b);
      assert.ok((await view()).lastStoredAt);
      return {schema_version:2,plan_revision:plan.plan,sequence,stream_id:sent.stream,
        events:events.map(({id,sample})=>({definition_id:id,definition_version:'1.0.0',resource_key:'delivery-job',sample}))};
    }
    const old=await bind(1);
    assert.equal((await view()).utcPoints.used,1);
    const delta=await submit(both);
    assert.deepEqual(delta.changes.added,['delivery_ratio']);
    assert.equal(delta.changes.dailyPointsDelta,96);
    if(webConsole&&browser)await reviewPanel('拒绝变更');
    else await review('reject');
    assert.deepEqual(await active(),machinePlan);
    await submit(both);
    await review('approve');
    await api('/collector/v2/batches',{body:old,bearer,expected:409});
    const full=await bind(2);
    assert.equal((await api('/collector/v2/batches',{body:full,bearer})).status,'duplicate');
    assert.equal((await view()).utcPoints.used,3);
    assert.deepEqual((await scoped(base+'resources')).checks.map(c=>c.quality),['partial','no_samples']);
    passed('approval, rejected change, online addition, stale plan denied and cumulative daily usage');

    const first=await view();
    await act('pause',{guard:first.guard});
    await act('resume',{guard:first.guard},409);
    await api('/collector/v2/batches',{bearer,body:full,expected:403});
    assert.equal((await view()).paused,true);
    const hostPoint={...host,observed_at:Date.now()};
    const sendHost=expected=>api('/collector/v1/host',{body:hostPoint,bearer:read('host-key'),expected});
    const beforePause=await view();
    assert.equal(pause('business',0).businessPaused,true);
    assert.throws(()=>resume('business',0));
    assert.equal((await sendHost(200)).status,'stored');
    assert.equal(status().invitation.publisherPaused,true);
    assert.equal(status().invitation.activeRevision,'1.0.2');
    assert.ok(status().hosts[0].lastStoredAt);
    await act('resume',{guard:beforePause.guard},409);
    await act('resume',{guard:(await view()).guard},409);
    assert.equal(pause('all',1).hostPaused,true);
    await sendHost(403);
    await checkPage('platform holds cannot be cleared by the publisher',async page=>{
      await openPanel(page);
      await page.locator('#developer-panel .dev-hold').getByText('平台已暂停主机和业务接收').waitFor();
      assert.equal(await page.getByText('恢复业务写入',{exact:true}).count(),0);
      await page.setViewportSize({width:320,height:800});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    });
    assert.deepEqual(resume('all',2).holds,['business']);
    await sendHost(200);
    assert.equal(resume('business',3).businessPaused,false);
    await api('/v2/plans/active',{bearer,expected:403});
    await act('resume',{guard:(await view()).guard});
    assert.equal(pause('host',4).businessPaused,false);
    await sendHost(403);
    assert.equal((await active()).plan_revision,full.plan_revision);
    assert.equal(resume('host',5).hostPaused,false);
    assert.equal(pause('business',6).epoch,7);
    await api('/v2/plans/active',{bearer,expected:403});
    await api('/collector/v2/batches',{bearer,body:full,expected:403});
    assert.equal((await scoped(base+'resources')).checks[1].quality,'no_samples');
    assert.equal((await view()).utcPoints.used,3);
    assert.equal(resume('business',7).epoch,8);
    assert.equal((await api('/collector/v2/batches',{bearer,body:full})).status,'duplicate');
    assert.equal(status().history.length,8);
    passed('online operator holds, scoped readback, independent publisher pause, stale epoch rejection and deduplication');
    await checkPage('host and business readback, rollback preview',async page=>{
      await page.selectOption('#list','demo-queue/test');
      await page.locator('#overview .host .count').getByText('5/5 有效').waitFor();
      await page.locator('#business-metrics .q-no_samples').waitFor();
      await page.click('#developer');
      await page.locator('#developer-panel').getByText('零样本',{exact:true}).waitFor();
      const [manifestDownload]=await Promise.all([page.waitForEvent('download'),
        page.getByText('保存生效清单',{exact:true}).click()]);
      await manifestDownload.saveAs(file('saved.json'));
      assert.equal(sha(read('saved.json')),first.active.hash);
      await page.getByText('回退到上一版',{exact:true}).click();
      await page.locator('.dev-change').getByText(/移除 delivery_ratio/).waitFor();
      await page.screenshot({path:join(previews,'rollback.png'),fullPage:true});
      await page.getByText('提交复核',{exact:true}).click();
      await page.locator('.dev-tag').getByText('待复核').waitFor();
    });
    if(!browser)await submit(first.previous);
    await review('approve');
    const reverted=await active();
    assert.notEqual(reverted.plan_revision,old.plan_revision);
    assert.notEqual(reverted.plan_revision,full.plan_revision);
    await api('/collector/v2/batches',{body:full,bearer,expected:409});
    await bind(3);
    const last=await view();
    assert.equal(last.utcPoints.used,4);
    assert.deepEqual(last.active.selected,task);
    assert.equal((await scoped(base+'resources')).checks.length,1);
    assert.deepEqual(last.history.map(x=>x.state),['active','superseded','rejected','superseded']);
    passed('pause and resume, removal by reviewed rollback with fresh revision, old batch refused');
    await submit(last.previous);
    await review('approve');
    const restored=await active();
    assert.notEqual(restored.plan_revision,full.plan_revision);
    assert.equal((await scoped(base+'resources')).checks[1].quality,'missing');
    const previousBatch=await bind(4);
    assert.equal((await view()).utcPoints.used,6);
    assert.equal((await scoped(base+'resources')).checks[1].quality,'no_samples');
    passed('restored definition starts without old evidence and requires a fresh observation');
    const packageFile=join(instance,'test-products/demo-queue/resources/packages',kit.packages[0].file);
    const content=readFileSync(packageFile);
    writeFileSync(packageFile,'damaged');
    assert.equal((await view()).kit,null);
    await scoped(download,{expected:503});
    assert.deepEqual(await active(),restored);
    writeFileSync(packageFile,content);
    worker.postMessage('finish');
    const [{count,missed}]=await once(worker,'message');
    finished=true;
    assert.equal(missed,0);
    assert.ok(count>=3);
    const evidence=await scoped(list+'/demo-other/test/diagnostics');
    assert.equal(evidence.streams[0].rows,count);
    verifyRelease(release.directory);
    assert.equal(buildHash(),before);
    passed('verified unchanged build and '+count+' consecutive control receipts with no gaps over '+(Date.now()-started)+' ms');
    pause('all',8);
    await stop();
    await start();
    await sendHost(403);
    await api('/v2/plans/active',{bearer,expected:403});
    assert.deepEqual(status().holds,['all']);
    assert.deepEqual(resume('all',9).holds,[]);
    assert.equal((await sendHost(200)).status,'duplicate');
    passed('operator hold survived restart and kept the original host receipt');
    assert.deepEqual(await active(),restored);
    assert.equal((await view()).utcPoints.used,6);
    if(webConsole){
      const snapshot=await current();
      assert.ok(snapshot.audit.some(a=>a.action==='approve'&&a.actor==='reviewer'));
      assert.ok(snapshot.audit.some(a=>a.action==='reject'&&a.actor==='reviewer'));
      await checkPage('manager pause, audit and resume across viewport sizes',async page=>{
        const control=page.locator('.mi-control').filter({hasText:'全部接收'});
        await control.getByText('暂停接收',{exact:true}).click();
        await page.getByRole('dialog').locator('select').selectOption('review');
        await confirmAction(page,'暂停接收');
        await sendHost(403);
        await api('/v2/plans/active',{bearer,expected:403});
        for(const width of [1440,1024,390,320]){
          await page.setViewportSize({width,height:width===1440?1240:900});
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'overflow '+width);
          if([1440,390].includes(width)){
            await page.evaluate(async()=>{
              window.scrollTo(0,0);
              await document.fonts.ready;
              await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
            });
            await page.screenshot({path:join(previews,'console-'+width+'.png'),fullPage:width===390,
              ...(width===1440?{clip:{x:0,y:0,width,height:1100}}:{})});
          }
        }
        await control.getByText('解除暂停',{exact:true}).click();
        await confirmAction(page,'解除暂停');
      },'manager');
      if(!browser){
        await update('pause',{kind:'all',reason:'review'});
        await sendHost(403);
        await api('/v2/plans/active',{bearer,expected:403});
        await update('resume',{kind:'all',reason:'cleared'});
      }
      await managed('pause',{guard:snapshot.guard,kind:'all',reason:'review'},409);
      assert.equal(status().history[0].actor,'manager');
      assert.equal((await sendHost(200)).status,'duplicate');
      assert.deepEqual(await active(),restored);
      passed('web holds denied actual writes, preserved readback, resumed and rejected stale guards');
      const {checkRenewal,recover}=await import('./renewal-check.mjs');
      bearer=await checkRenewal(ctx,{current,update,managed,auth,b,manage,send,invitation,previousBatch,restored,
        view,act,previews,bearer});
      instance=await recover(ctx,instance,'renewed');
      await api('/v2/plans/active',{bearer:read('metrics-key'),expected:401});
      assert.deepEqual(await active(),restored);
      assert.equal((await api('/collector/v2/batches',{bearer,body:previousBatch})).status,'duplicate');
      assert.equal((await view()).utcPoints.used,7);
      assert.equal(status().invitation.generation,3);
      assert.equal(status().invitation.keyGeneration,2);
      assert.equal((await current()).audit[0].rotate,true);
      passed('cold restore retained the rotated grant, signed term, scoped audit, original quota and replay protection');
    }
    async function withdraw(){
      if(!webConsole)return operator('withdraw',instance,'demo-queue','test');
      if(!browser)return update('withdraw');
      await checkPage('manager withdraws business invitation',async page=>{
        await page.locator('.mi-box button.mi-danger').getByText('撤回邀请',{exact:true}).click();
        await confirmAction(page,'撤回邀请');
      },'manager');
    }
    await checkPage('withdrawal clears the open developer panel',async page=>{
      await openPanel(page);
      await withdraw();
      await page.getByText('刷新状态',{exact:true}).click();
      await page.locator('#developer-panel').waitFor({state:'hidden'});
      assert.equal(await page.innerText('#developer-panel'),'');
    });
    if(!browser)await withdraw();
    assert.equal(status().invitation.state,'withdrawn');
    await scoped(url,{expected:404});
    await scoped(download,{expected:404});
    await api('/v2/plans/active',{bearer,expected:403});
    await scoped(base+'resources',{expected:403});
    assert.equal((await scoped(base+'host')).checks.length,5);
    assert.equal((await scoped(list)).businesses.find(b=>b.id==='demo-queue').developer,undefined);
    passed('package corruption isolated, restart preserved rollback and live withdrawal invalidated old access');
    if(webConsole){
      await checkPage('revoke one host and filter the audit history',async page=>{
        await page.getByText('撤销凭据',{exact:true}).click();
        await confirmAction(page,'撤销主机凭据');
        await page.getByLabel('筛选审计操作').selectOption('revoke-host');
        assert.equal(await page.locator('.mi-event').count(),1);
      },'manager');
      if(!browser)await update('revoke-host',{id:(await current()).hosts[0].id});
      await sendHost(401);
      const row=await current();
      assert.equal(row.hosts[0].enabled,false);
      assert.deepEqual(row.audit.slice(0,2).map(a=>a.action),['revoke-host','withdraw']);
      operator('console-revoke',instance,'demo-queue','test','manager');
      assert.deepEqual((await managed()).products,[]);
      await managed('pause',{guard:row.guard,kind:'host',reason:'quota'},404);
      passed('independent host revocation, scoped audit, manager removal and old session refused');
      const {recover}=await import('./renewal-check.mjs');
      instance=await recover(ctx,instance,'retired','renewed');
      assert.equal(status().invitation.state,'withdrawn');
      assert.equal(status().hosts[0].enabled,false);
      await sendHost(401);
      await api('/v2/plans/active',{bearer,expected:401});
      await api('/v2/plans/active',{bearer:read('metrics-key'),expected:401});
      await scoped(url,{expected:404});
      assert.deepEqual((await managed()).products,[]);
      passed('stale snapshot refused and cold restore did not revive the invitation, old keys or manager rights');
    }
    console.log(JSON.stringify({releaseSha256:before,kit:kit.version,previews}));
  }finally{
    if(!finished)await worker.terminate();
  }
}
