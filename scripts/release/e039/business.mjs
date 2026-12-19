// Cross-project compatibility check. No field entrypoints, database credentials or business queries.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,createPublicKey,verify,X509Certificate} from 'node:crypto';
import {lstatSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {root} from '../../lib/foundation.mjs';
import {frontend} from '../e033f/build.mjs';
import {HostQueue} from '../../../p0/collector/queue.mjs';
import {validateApplication} from '../../../p0/collector/application-protocol.mjs';
import {readTaskSummary} from '../../../p0/collector/application-sample.mjs';
import {passiveApplication} from '../../../deploy/e030/passive.mjs';

const digest=data=>createHash('sha256').update(data).digest('hex');
async function signedModules(dir) {
  const folder=join(root,'../vite-ai-site/output/deploy/viteai-monitor-v1.5');
  const read=name=>{
    const file=join(folder,name),info=lstatSync(file);
    assert(info.isFile()&&info.nlink===1&&info.size<=65536);
    return readFileSync(file);
  };
  const key=createPublicKey(read('test-signing-public.pem'));
  assert.equal(key.asymmetricKeyType,'ed25519');
  assert.equal(digest(key.export({type:'spki',format:'der'})),'9f536a5b51d4577b72954322b536b90cd3fb8809c8c150325f17c4686bd7a414');
  function signed(name) {
    const bytes=read(name);
    assert(verify(null,bytes,key,read(name+'.sig')),name);
    return bytes;
  }
  const index=JSON.parse(signed('release-index.json'));
  assert.equal(index.version,'viteai-monitor-v1.5');
  assert.equal(index.collector,'viteai-monitor-v1.4');
  assert.equal(index.protocol,'v1');
  const bundle='viteai-live-A.tar.gz',archive=signed(bundle);
  assert.equal(digest(archive),index.hashes[bundle]);
  assert.equal(digest(archive),'1ef79041305b1476d85876771b84ab7baf44757b5a71b3dc6cf886a311252e61');
  function load(name,hash) {
    const bytes=execFileSync('tar',['-xzOf','-','live/'+name],{input:archive,maxBuffer:65536});
    assert.equal(digest(bytes),hash);
    const file=join(dir,name);
    writeFileSync(file,bytes,{flag:'wx',mode:0o600});
    return import(pathToFileURL(file).href);
  }
  const {tick}=await load('live.mjs','920ebddce54d3f758c22b1083875a063c3d212ed35394acc0b67c104c1dfb2f2');
  const {createApprovalExporter}=await load('approval-notice.mjs','0baabc1706f831a90314e7a2a857bb290a1f3e1285d3c2408976a9afa78b4c13');
  return {tick,createApprovalExporter};
}

async function display({origin,ca,session,report}) {
  const spki=createHash('sha256').update(new X509Certificate(ca).publicKey.export({type:'spki',format:'der'})).digest('base64');
  const browser=await frontend('playwright').chromium.launch({channel:'chrome',headless:true,args:['--no-proxy-server',
    '--host-resolver-rules=MAP mily.midimily.com 127.0.0.1, MAP * ~NOTFOUND','--ignore-certificate-errors-spki-list='+spki]});
  try {
    const ctx=await browser.newContext({viewport:{width:1280,height:850},locale:'zh-CN'});
    await ctx.addCookies([{name:'__Host-mily_monitor',url:origin,value:session,secure:true,httpOnly:true,sameSite:'Strict'}]);
    const page=await ctx.newPage(),errors=[];
    page.setDefaultTimeout(8000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(origin);
    await page.locator('#businesses').waitFor();
    await page.selectOption('#list','vite-ai/production');
    const task=page.locator('#overview .task');
    await task.getByText('3/4 有效',{exact:true}).waitFor();
    assert.match(await task.innerText(),/3 条/);
    assert.match(await task.innerText(),/94 秒/);
    assert.match(await task.innerText(),/最近成功\s+暂无数据/);
    assert(await page.locator('#resources').isHidden());
    const out=join(root,'.local/e039');
    mkdirSync(out,{recursive:true});
    await page.locator('.alpha').evaluate(el=>{el.textContent='本机演练 · 合成数据';});
    await page.screenshot({path:join(out,'business-v1.png'),fullPage:true});
    await page.setViewportSize({width:390,height:844});
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await report(3,94,{age:180000});
    await page.click('#refresh');
    await task.getByText('0/4 有效',{exact:true}).waitFor();
    assert.doesNotMatch(await task.innerText(),/94 秒|3 条/);
    await report(0,0,{enabled:false});
    await page.click('#refresh');
    await task.getByText('摘要未接入',{exact:true}).first().waitFor();
    assert.equal(await task.getByText('摘要未接入',{exact:true}).count(),4);
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
}

// Re-read the stored packet independently, then run the producer's own offline matcher.
function matchReceipt(dir,sequence) {
  const pilot=join(root,'../vite-ai-site/output/deploy/viteai-approval-pilot-v1');
  const matcher=readFileSync(join(pilot,'match.py'));
  assert.equal(digest(matcher),'de7ab0e50834a5c500df7d23bf9381cef88d2d78735363c7d030f5a1c683fbdb');
  const a={format:1,installation:'vite-ai-production-a',task:JSON.parse(readFileSync(join(dir,'approval-notice.json'))),
    receiptMs:Date.now(),applicationSequence:sequence,taskStatus:'ok',temporaryFlag:'off'};
  writeFileSync(join(dir,'A.json'),JSON.stringify(a),{flag:'wx',mode:0o600});
  const check=`import sys,json
from pathlib import Path
sys.path.insert(0,sys.argv[1])
import approval,notice
a=notice.parse(Path("A.json").read_bytes())
b=notice.project(Path.cwd()/"receiver.sqlite",approval.from_a(a))
notice.require(approval.compare(a,b)=="ok")
Path("B.json").write_text(json.dumps(b))`;
  execFileSync('python3',['-I','-B','-c',check,join(root,'scripts/release/e039')],{cwd:dir});
  const result=execFileSync('python3',['-I','-B','-c',matcher.toString(),'A.json','B.json'],{cwd:dir,encoding:'utf8'});
  assert.match(result,/\[OK\].*queue=ok/);
}

export async function exerciseBusiness({dir,call,origin,ca,session,wire,v1,releaseId}) {
  assert.equal(releaseId,'e038-d7ab1f6d10314276799f3974');
  const {tick,createApprovalExporter}=await signedModules(dir);
  let now,sourceTime,row,queries=0;
  const summary=join(dir,'approval-notice.json');
  const collect=createApprovalExporter({directory:dir,now:()=>sourceTime,proof:false,
    connection:{query:async({timeout})=>{queries++;assert.equal(timeout,1000);return [row];}}});
  assert.equal(await collect({workerEnabled:true,pressure:true}),'skipped');
  assert.equal(await collect({workerEnabled:false,pressure:false}),'disabled');
  assert.equal(queries,0);
  const api={
    guard:()=>null,sampleHost:async()=>({...wire('host'),observed_at:now}),
    serviceUnit:'viteai-product.service',sampleService:async()=>wire('application').values.service,
    passiveApplication,probeHealth:async(url,kind,profile)=>{
      assert.deepEqual([url,kind,profile],['http://127.0.0.1:3002','live','product-v1']);
      return {state:'pass',reason:'ok'};
    },
    readTaskSummary:(path,key)=>{
      assert.equal(path,'/var/lib/viteai-monitor/approval-notice.json');
      assert.equal(key,'approval-notice');
      return readTaskSummary(summary,key);
    }
  };
  const overview=()=>call('/monitor/api/businesses/vite-ai/production/overview',200,{session});
  const queues=[new HostQueue(join(dir,'host.sqlite')),new HostQueue(join(dir,'app.sqlite'),validateApplication)];
  const application='/collector/v1/application';
  let packet;
  async function report(backlog,oldest,{age=0,enabled=true}={}) {
    now=Date.now();
    sourceTime=now-age;
    if(enabled){
      row={heartbeat_ms:sourceTime-5000,pending_count:backlog,oldest_ms:backlog?sourceTime-oldest*1000:null};
      assert.equal(await collect({workerEnabled:true,pressure:false}),'written');
    }
    const result=await tick({api,queues,now:()=>now,notice:()=>enabled,proof:()=>false,
      send:(kind,sample)=>{
        if(kind==='application')packet=sample;
        return call('/collector/v1/'+kind,200,{token:v1,body:sample});
      }});
    assert.equal(result.event,'reported',JSON.stringify(result));
    assert.deepEqual(result.ack,{host:'stored',application:'stored'});
    const view=await overview();
    const check=id=>view.checks.find(c=>c.checkId==='task-'+id);
    assert.equal(view.coverage.applicable,12);
    assert.equal(check('success').status,'unknown');
    assert.equal(check('success').value,null);
    if(!enabled||age>=180000) {
      assert.equal(view.coverage.fresh,7);
      for(const id of ['heartbeat','backlog','oldest'])assert.equal(check(id).value,null);
      assert.equal(check('heartbeat').sourceReason,enabled?'unavailable':'not_configured');
    } else {
      assert.equal(result.taskStatus,'ok');
      assert.equal(view.coverage.fresh,10);
      assert.equal(check('heartbeat').value,sourceTime-5000);
      assert.equal(check('backlog').value,backlog);
      assert.equal(check('oldest').value,oldest);
      assert.equal(check('backlog').status,backlog>10?'fail':'pass');
      assert.equal(check('oldest').status,oldest>300?'fail':'pass');
    }
  }
  try {
    assert.equal((await overview()).coverage.fresh,7);
    await report(0,0);
    await report(11,301);
    await report(3,94);
    assert.equal((await call(application,200,{token:v1,body:packet})).status,'duplicate');
    const invalid=structuredClone(packet);
    invalid.sequence++;
    invalid.values.task.unexpected=true;
    await call(application,400,{token:v1,body:invalid});
    matchReceipt(dir,packet.sequence);
    await display({origin,ca,session,report});
    for(const q of queues)assert.equal(q.status().queued,0);
    console.log(JSON.stringify({releaseId,collector:'viteai-monitor-v1.4',protocol:'v1',scope:'vite-ai/production',
      synthetic:true,bothMatchers:true,coverage:[7,10,10,10,7,7],task:'3/4',proof:false,ready:false,liveVerifiedOnVps:false}));
  } finally {for(const q of queues)q.close();}
}
