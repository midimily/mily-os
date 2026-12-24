// Real local HTTPS + workerd + SQLite. No VPS, external model or notification channel.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {request} from 'node:https';
import {once} from 'node:events';
import {createHash,randomBytes,X509Certificate} from 'node:crypto';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {root} from '../lib/foundation.mjs';
import {buildEnvironment} from '../p0/process.mjs';
import {createProposal} from '../../tools/monitoring-kit/exchange.mjs';
import {matchBatchReceipt} from '../../tools/monitoring-kit/batch.mjs';

process.umask(0o077);
const args=process.argv.slice(2),multi=args[0]==='--coexistence',kit=args[0]==='--kit';
const demo=args[0]==='--demo',webConsole=demo||args[0]==='--console',invite=webConsole||args[0]==='--invite';
if(multi||kit||invite)args.shift();
const smoke=demo&&args[0]==='--smoke';
const browser=demo||args[0]==='--browser';
if(args.length!==(demo?Number(smoke):Number(browser)))throw Error('Expected beta:check [--coexistence | --kit | --invite | --console] [--browser] or --demo [--smoke]');
const p0=join(root,'.local/p0'),node=realpathSync(join(p0,'toolchain/node_modules/node/bin/node'));
const workerd=realpathSync(join(p0,'toolchain/node_modules/workerd/bin/workerd'));
const work=mkdtempSync(join(p0,'beta-check-')),instance=join(work,'instance');
const file=name=>join(work,name),example=name=>join(root,'docs/integration/beta',name+'.json');
const save=(name,value)=>writeFileSync(file(name),JSON.stringify(value),{flag:'wx',mode:0o600});
const read=name=>readFileSync(file(name),'utf8');
const env=buildEnvironment(process.env.PATH);
const command=(...args)=>JSON.parse(execFileSync(node,args,{cwd:root,encoding:'utf8',env,timeout:60000,stdio:['ignore','pipe','pipe']}));
const operator=(...args)=>command('scripts/beta/operator.mjs',...args);
async function freePort() {
  const listener=createServer().listen(0,'127.0.0.1');
  await once(listener,'listening');
  const port=listener.address().port;
  await new Promise(done=>listener.close(done));
  return port;
}
let supervisor,chrome,release,port,origin,ca,cookie;
const completed=[];
const passed=name=>{completed.push(name);console.log('PASS',name)};
async function start(folder=instance,build=release) {
  const child=supervisor=spawn(node,[join(build.directory,'cli.mjs'),'serve',folder],
    {cwd:work,env,stdio:['ignore','pipe','inherit','ipc']});
  const timeout=setTimeout(()=>child.kill(),20000);
  try {
    const [message]=await Promise.race([once(child.stdout,'data'),
      once(child,'exit').then(()=>{throw Error('beta_start_failed')})]);
    const ready=JSON.parse(message);
    assert.equal(ready.event,'ready');
    assert.equal(ready.identityAvailable,true);
    assert.equal(ready.buildId,build.buildId);
  } finally {clearTimeout(timeout);}
}
async function stop() {
  if(!supervisor||supervisor.exitCode!==null||supervisor.signalCode!==null)return;
  const child=supervisor;
  const end=once(child,'exit');
  child.kill('SIGTERM');
  const timer=setTimeout(()=>child.kill('SIGKILL'),8000);
  try {assert.equal((await end)[0],0);} finally {clearTimeout(timer);supervisor=null;}
}
function api(path,{body,bearer,expected=200,session=cookie,ref,binary=false}={}) {
  const payload=body===undefined?null:Buffer.from(typeof body==='string'?body:JSON.stringify(body));
  const headers=bearer?{authorization:'Bearer '+bearer}:
    {'sec-fetch-site':'same-origin','x-mily-request':'monitor',...(payload?{origin}:{}),...(session?{cookie:session}:{})};
  if(ref)headers['x-mily-session-ref']=ref;
  if(payload)Object.assign(headers,{'content-type':'application/json','content-length':payload.length});
  return new Promise((yes,no)=>{
    const req=request({host:'127.0.0.1',port,path,ca,servername:'localhost',agent:false,
      method:payload?'POST':'GET',headers:{...headers,host:'localhost:'+port}},res=>{
      const chunks=[];
      res.on('data',part=>chunks.push(part));
      res.on('end',()=>{
        try {
          assert.equal(res.statusCode,expected,path+' status '+res.statusCode+' expected '+expected);
          assert.match(res.headers['cache-control'],/\bno-store\b/);
          if(path==='/monitor/api/login')cookie=res.headers['set-cookie'][0].split(';')[0];
          yes(binary?Buffer.concat(chunks):JSON.parse(Buffer.concat(chunks)));
        } catch(error){no(error);}
      });
    });
    req.on('error',no);
    req.setTimeout(6000,()=>req.destroy(Error('timeout')));
    req.end(payload);
  });
}
const list='/monitor/api/businesses',hostPath='/collector/v1/host',batchPath='/collector/v2/batches';
const view=(id,kind)=>list+'/'+id+'/test/'+kind;
const password=randomBytes(18).toString('hex');
const extraAccount=webConsole?'manager':'viewer';
const viewerPassword=randomBytes(18).toString('hex');
const reviewPassword=randomBytes(18).toString('hex');
const contexts=new Map();
async function checkPage(mode,inspect,review=false) {
  if(!browser)return;
  if(!chrome){
    const load=createRequire(join(p0,'upstream/packages/workshop-frontend/package.json'));
    const {chromium}=load('playwright');
    const pin=createHash('sha256').update(new X509Certificate(ca).publicKey.export({type:'spki',format:'der'})).digest('base64');
    chrome=await chromium.launch({channel:'chrome',headless:!demo||smoke,args:['--ignore-certificate-errors-spki-list='+pin]});
  }
  const reuse=webConsole&&contexts.has(review);
  if(webConsole&&!reuse)contexts.set(review,await chrome.newContext(demo&&!smoke?{viewport:null}:{}));
  const page=webConsole?await contexts.get(review).newPage():await chrome.newPage();
  page.setDefaultTimeout(8000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  try {
    await page.goto(origin);
    if(!reuse){
      await page.fill('#username',review==='manager'?extraAccount:review?'reviewer':'operator');
      await page.fill('#password',review==='manager'?viewerPassword:review?reviewPassword:password);
      await page.click('#login-form button');
    }
    if(inspect)await inspect(page);
    else if(mode==='empty'){
      await page.getByText(/暂无可见产品/).waitFor();
      assert.equal(await page.isVisible('#businesses'),false);
    } else {
      await page.selectOption('#list','demo-queue/test');
      await page.locator('#business-metrics .q-no_samples').waitFor();
      assert.match(await page.innerText('#overview'),/主机未接入/);
      assert.doesNotMatch(await page.innerText('#business-metrics'),/%/);
      assert.equal(await page.isVisible('#host'),false);
      await page.click('#diagnostics');
      await page.getByText('生效清单 1.0.0').waitFor();
      assert.doesNotMatch(await page.innerText('#diagnostic-panel'),/\/ 12 有效/);
      await page.selectOption('#list','demo-host/test');
      await page.locator('#overview .host .count').getByText('5/5 有效').waitFor();
      assert.equal(await page.isVisible('#application'),false);
      assert.equal(await page.isVisible('#business-panel'),false);
      assert.match(await page.innerText('#overview'),/健康未知/);
      assert.match(await page.innerText('#overview'),/暂无可见业务指标/);
      assert.doesNotMatch(await page.innerText('#overview'),/服务心跳|关键任务/);
      for(const width of [1280,390,320]){
        await page.setViewportSize({width,height:840});
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      }
    }
    assert.deepEqual(errors,[]);
    passed('Chrome '+mode);
  } finally {if(!demo)await page.close();}
}
try {
  operator('keys',file('keys'));
  release=command('scripts/p0/alpha-build.mjs','--beta-test',file('keys/verify.pem'));
  const cli=join(release.directory,'cli.mjs');
  port=await freePort();
  let kernelPort=await freePort();
  while(kernelPort===port)kernelPort=await freePort();
  origin='https://localhost:'+port;
  save('config.json',{node,workerd,listenHost:'127.0.0.1',origin,port,kernelPort});
  const {hashPassword}=await import(pathToFileURL(join(release.directory,'password.mjs')));
  const passwordHash=Buffer.from(await hashPassword('operator',password)).toString('hex');
  const accounts=[{username:'operator',passwordHash}];
  if(invite)accounts.push({username:'reviewer',passwordHash:Buffer.from(await hashPassword('reviewer',reviewPassword)).toString('hex')});
  if(multi||invite)accounts.push({username:extraAccount,passwordHash:Buffer.from(await hashPassword(extraAccount,viewerPassword)).toString('hex')});
  save('enroll.json',{accounts,businesses:[],grants:[]});
  writeFileSync(file('test.cnf'),'[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost\nbasicConstraints=critical,CA:TRUE\n');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout','tls-key.pem','-out','tls-cert.pem',
    '-days','1','-config','test.cnf'],{cwd:work,stdio:'ignore',env});
  ca=read('tls-cert.pem');
  command(cli,'init',release.directory,instance,file('config.json'),file('enroll.json'),file('tls-key.pem'),file('tls-cert.pem'));
  await start();
  await api(list,{expected:401});
  await api('/monitor/api/login',{body:{username:'operator',passwordHash}});
  assert.deepEqual(await api(list),{businesses:[]});
  await api(view('demo-queue','overview'),{expected:404});
  passed('empty instance, login and denied unregistered read');
  if(!demo)await checkPage('empty');
  if(!invite)await stop();

  if(demo){
    const {demoConsole}=await import('./demo-console.mjs');
    await demoConsole({instance,file,example,save,operator,checkPage,smoke});
  }else if(invite){
    const {checkInvitation}=await import('./invitation-check.mjs');
    await checkInvitation({release,instance,file,example,read,save,operator,command,start,stop,api,list,passed,origin,
      checkPage,accounts,session:()=>cookie,browser,webConsole});
  }else if(kit){
    const {checkKit}=await import('./kit-check.mjs');
    await checkKit({cli,instance,file,example,read,save,operator,command,start,stop,api,list,passed,origin,checkPage});
  }else if(multi){
    const {coexistence}=await import('./coexistence.mjs');
    await coexistence({cli,instance,release,file,example,read,save,command,operator,start,stop,api,list,hostPath,batchPath,
      accounts,checkPage,passed,root});
  }else await independent(cli);
  console.log(JSON.stringify({build:release.buildId,checks:completed.length,environment:'localhost/'+(multi?'test+staging':'test'),production:false}));
} finally {
  try {await chrome?.close();} finally {
    try {await stop();} finally {rmSync(work,{recursive:true,force:true});}
  }
}

async function independent(cli){
  const product=JSON.parse(readFileSync(example('product')));
  save('product.json',{...product,businessId:'demo-host',name:'主机示例'});
  save('host.json',{...JSON.parse(readFileSync(example('host'))),id:'demo-host-install',businessId:'demo-host'});
  operator('register',instance,file('product.json'));
  command(cli,'install-collector',instance,file('host.json'),file('host-key'));
  operator('register',instance,example('product'));
  const approval=operator('approve',instance,example('policy'),example('manifest'),file('keys/owner.pem'),file('metrics-key'));
  const host=read('host-key'),metrics=read('metrics-key');
  await start();
  const products=(await api(list)).businesses;
  assert.equal(products.length,2);
  assert.equal(products.find(b=>b.id==='demo-queue').resourceMetrics,true);
  assert.equal(products.find(b=>b.id==='demo-host').resourceMetrics,undefined);
  const summary=id=>api(view(id,'overview')),resources=()=>api(view('demo-queue','resources'));
  assert.equal((await summary('demo-host')).coverage.fresh,0);
  assert.equal((await summary('demo-queue')).coverage.applicable,0);
  assert.deepEqual((await resources()).checks.map(c=>c.quality),['missing','missing']);
  await api(view('demo-host','resources'),{expected:404});
  await api(view('demo-host','application'),{expected:404});
  await api(view('demo-queue','host'),{expected:404});
  await api(view('demo-queue','monitoring'),{expected:404});
  await api(list+'/demo-queue/production/overview',{expected:404});
  const plan=await api('/v2/plans/active',{bearer:metrics});
  assert.equal(plan.plan_revision,approval.planRevision);
  assert.equal(plan.project_key,'demo-queue');
  passed('independent registrations, empty evidence and signed active plan');

  const sample=JSON.parse(readFileSync(join(root,'docs/integration/wire/host.json')));
  const proposal=createProposal('test','-',example('manifest'));
  const batch={schema_version:2,plan_revision:plan.plan_revision,stream_id:sample.stream_id,sequence:1,
    events:JSON.parse(proposal.manifest_json).definitions.map((d,i)=>({definition_id:d.id,definition_version:d.version,
      resource_key:d.resource,sample:proposal.samples[i]}))};
  const sendHost=(body,expected=200)=>api(hostPath,{body,bearer:host,expected});
  const sendMetrics=(body,expected=200)=>api(batchPath,{body,bearer:metrics,expected});
  await api(hostPath,{body:sample,bearer:metrics,expected:401});
  await api(batchPath,{body:batch,bearer:host,expected:401});
  const reject=JSON.parse(readFileSync(example('rejections')));
  await sendHost({...sample,values:{...sample.values,...reject.host.values}},400);
  await sendHost('{"sequence":1,'+JSON.stringify(sample).slice(1),400);
  for(const [index,patch] of [reject.task,reject.ratio].entries()){
    const bad=structuredClone(batch);
    Object.assign(bad.events[index].sample,patch);
    await sendMetrics(bad,400);
  }
  await sendHost({...sample,businessId:'demo-queue'},400);
  await sendMetrics({...batch,plan_revision:'0'.repeat(64)},409);
  await sendMetrics({...batch,environment:'production'},400);
  assert.equal((await resources()).coverage.missing,2);
  assert.equal((await api(view('demo-host','diagnostics'))).streams[0].rows,0);
  const old=Date.now()-4000000;
  sample.observed_at=old;
  assert.equal((await sendHost(sample)).status,'stored');
  const [task,ratio]=batch.events.map(e=>e.sample);
  task.observed_at=task.last_heartbeat_at=ratio.observed_at=ratio.window_end=old;
  ratio.window_start=old-900000;
  matchBatchReceipt(batch,await sendMetrics(batch));
  assert.equal((await summary('demo-host')).coverage.expired,5);
  assert.ok((await api(view('demo-host','host'))).checks.every(row=>row.reason==='expired'&&row.value===null));
  assert.deepEqual((await resources()).checks.map(c=>c.quality),['expired','expired']);
  passed('wrong identities, spoofed scope, wrong plan and expired evidence');

  sample.sequence=batch.sequence=2;
  const now=Date.now();
  sample.observed_at=task.observed_at=task.last_heartbeat_at=ratio.observed_at=ratio.window_end=now;
  ratio.window_start=now-900000;
  assert.equal((await sendHost(sample)).status,'stored');
  const ack=await sendMetrics(batch);
  matchBatchReceipt(batch,ack);
  assert.equal(ack.status,'stored');
  const before=await resources();
  assert.deepEqual(before.checks.map(c=>c.quality),['partial','no_samples']);
  assert.equal(before.checks[1].value,null);
  const overview=await summary('demo-host');
  assert.equal(overview.coverage.fresh,5);
  assert.equal(overview.health,'unknown');
  assert.equal(overview.checks.length,5);
  assert.deepEqual((await api(view('demo-host','diagnostics'))).streams.map(s=>s.kind),['host']);
  assert.equal((await api(view('demo-queue','diagnostics'))).streams.length,0);
  passed('host-only 5 checks, business-only task and zero-sample ratio');
  await checkPage('independent streams');
  await stop();
  await start();
  assert.equal((await sendHost(sample)).status,'duplicate');
  assert.equal((await sendMetrics(batch)).status,'duplicate');
  await sendHost({...sample,values:{...sample.values,cpu:.9}},409);
  await sendMetrics({...batch,events:batch.events.slice(0,1)},409);
  assert.deepEqual((await resources()).checks,before.checks);
  assert.deepEqual((await summary('demo-host')).checks,overview.checks);
  assert.equal((await api(view('demo-queue','diagnostics'))).extension.utcPoints.used,4);
  const groups=async id=>(await api(view(id,'trends/1h'))).groups;
  const hostHistory=await groups('demo-host'),metricsHistory=await groups('demo-queue');
  assert.deepEqual(hostHistory.map(g=>g.label),['主机资源']);
  assert.ok(hostHistory[0].series[0].points.some(p=>p?.value===sample.values.cpu));
  assert.equal(metricsHistory.length,2);
  assert.ok(metricsHistory.every(g=>g.label.includes('delivery-job')));
  assert.ok(metricsHistory.some(g=>g.series.some(s=>s.id==='heartbeat'&&s.points.some(p=>p?.value===now))));
  passed('durable evidence, duplicate acknowledgements and conflicts after restart');

  command(cli,'revoke-collector',instance,'demo-host-install');
  await sendHost(sample,401);
  assert.equal((await summary('demo-host')).source.state,'revoked');
  assert.equal((await summary('demo-host')).coverage.fresh,0);
  assert.deepEqual(await groups('demo-host'),[]);
  assert.equal((await sendMetrics(batch)).status,'duplicate');
  await stop();
  operator('revoke',instance,'demo-queue','demo-queue-metrics');
  await start();
  await sendMetrics(batch,401);
  await api(view('demo-queue','resources'),{expected:404});
  assert.deepEqual(await groups('demo-queue'),[]);
  assert.ok((await api(list)).businesses.every(b=>!b.resourceMetrics));
  passed('revocation blocks writes and hides prior values');
}
