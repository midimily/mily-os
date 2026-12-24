// A disposable, synthetic test instance. Only Playwright sees login values.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildKit} from './kit.mjs';

export async function demoConsole({instance,file,example,save,operator,checkPage,smoke}){
  const kit=buildKit(file('candidate'));
  const product={businessId:'demo-queue',environment:'test',name:'测试投递',subject:'operator',reviewer:'reviewer'};
  save('product.json',product);
  save('invite.json',{...JSON.parse(readFileSync(example('policy'))),reviewer:product.reviewer,kitKeySha256:kit.keySha256});
  operator('register',instance,file('product.json'));
  operator('console-grant',instance,product.businessId,product.environment,'manager');
  operator('host',instance,example('host'),file('host-key'));
  operator('prepare',instance,file('invite.json'),example('manifest'),file('keys/owner.pem'),file('metrics-key'),kit.directory);

  const pages=[];
  async function open(role,account){
    await checkPage('本机演示 · '+account,async page=>{
      await page.locator('#identity').filter({hasText:account}).waitFor({state:'attached'});
      if(role==='manager'){
        await page.locator('#intake-panel').getByText('发放邀请',{exact:true}).waitFor();
        assert.equal(await page.isVisible('#picker'),false);
      }else{
        await page.locator('#list').waitFor({state:'attached'});
        assert.equal(await page.isVisible('#intake'),false);
        assert.equal(await page.isVisible('#developer'),false);
      }
      pages.push(page);
    },role);
  }
  await open(true,'reviewer');
  await open(false,'operator');
  await open('manager','manager');
  if(smoke){
    const [reviewer,author,manager]=pages;
    await manager.getByText('发放邀请',{exact:true}).click();
    await manager.getByRole('dialog').getByText('确认发放邀请').click();
    await manager.locator('#intake-panel').getByText(/已完成发放邀请/).waitFor();
    await author.bringToFront();
    await author.reload();
    await author.locator('#developer').waitFor();
    await reviewer.bringToFront();
    await reviewer.reload();
    await reviewer.locator('#intake').waitFor();
    console.log('PASS 本机演示发放，提交人与独立审批人分别获得入口');
    return;
  }
  console.log('mily-os 本机演示 · demo-queue/test · 仅合成数据');
  console.log('在 manager 窗口发放邀请。在 operator 窗口刷新后进入「开发者接入」并提交。');
  console.log('在 reviewer 窗口刷新后进入「产品接入管理」审批。回到 manager 窗口核对接收控制和审计。');
  console.log('关闭三个演示窗口或按 Ctrl+C 结束。30 分钟后自动退出，临时数据不保留。');
  await new Promise(resolve=>{
    function finish(){
      clearTimeout(timer);
      for(const signal of ['SIGINT','SIGTERM'])process.off(signal,finish);
      resolve();
    }
    const timer=setTimeout(finish,30*60*1000);
    for(const signal of ['SIGINT','SIGTERM'])process.once(signal,finish);
    const check=()=>{if(pages.every(page=>page.isClosed()))finish();};
    for(const page of pages)page.once('close',check);
    check();
  });
}
