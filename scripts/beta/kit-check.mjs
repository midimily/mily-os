import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {buildKit} from './kit.mjs';
import {roles,receiver} from '../../tools/beta-kit/verify.mjs';
import {sha} from '../../tools/beta-kit/sdk.mjs';

// Run the packaged entry points in separate processes. Only this harness owns
// the test platform and may inspect its isolated synthetic queue for replay.
export async function checkKit({cli,instance,file,example,read,save,operator,command,start,stop,api,list,passed,origin,checkPage}){
  const {directory}=buildKit(file('candidate'));
  for(const role of roles){
    const verified=command(directory+'/verify.mjs',directory+'/release',directory+'/trust/verify.pem',role,receiver,file(role));
    assert.equal(verified.verified,true);
  }
  const project=file('product');
  command(file('skill/scripts/starter.mjs'),'init','both','demo-queue','test',project);
  const report=command(file('sdk/cli.mjs'),'check',project);
  assert.equal(report.reported,false);
  assert.equal(report.business.dailyPoints,1536);
  const policy=file('policy.json'),manifest=project+'/manifest.json',owner=file('keys/owner.pem');
  const load=name=>JSON.parse(read('product/'+name+'.json'));
  const host=load('host.example'),installation='demo-queue-metrics';
  save('policy.json',{businessId:host.businessId,environment:'test',installationId:installation,subject:'operator',
    manifestSha256:report.business.sha256,maxDailyPoints:1800,maxSeries:2});
  operator('register',instance,example('product'));
  command(cli,'install-collector',instance,project+'/host.example.json',file('host-key'));
  const approval=operator('approve',instance,policy,manifest,owner,file('metrics-key'));
  const common={receiver,project_key:'demo-queue',environment:'test',origin,caFile:file('tls-cert.pem'),expires_at:approval.expiresAt};
  const credential=name=>({credentialFile:file(name),collector_sha256:sha(read(name))});
  const metrics={...common,kind:'business',installation_id:installation,...credential('metrics-key'),sourceFile:file('summary.json'),
    manifestFile:manifest,manifest_sha256:report.business.sha256,plan_revision:approval.planRevision};
  const machine={...common,kind:'host',installation_id:host.id,...credential('host-key'),sourceFile:file('values.json'),
    manifestFile:null,manifest_sha256:null,plan_revision:null};
  const manage=(...args)=>command(file('operator/manage.mjs'),...args);
  const send=state=>{
    try{return command(file('runtime/send.mjs'),'once',state);}
    catch(error){if(error.status===2)return JSON.parse(error.stdout);throw error;}
  };
  const h=file('host-state'),b=file('metrics-state');
  for(const [config,state] of [[machine,h],[metrics,b]]){
    const name=config.kind+'.config';
    save(name,config);
    assert.equal(manage('preview',file(name)).authorization,'not_checked');
    const installed=manage('install',file(name),state);
    assert.equal(installed.enabled,false);
    assert.equal(manage('install',file(name),state).stream,installed.stream);
    assert.equal(send(state).result,'disabled');
    manage('enable',state);
  }
  passed('five verified archives, generated project and two independent disabled installs');
  const now=Date.now(),job=load('job.sample'),ratio=load('ratio.sample'),values=load('host.sample').values;
  job.observed_at=job.last_heartbeat_at=ratio.observed_at=ratio.window_end=now;
  ratio.window_start=now-900000;
  save('values.json',{observed_at:now,values});
  save('summary.json',[{id:'delivery_job',sample:job},{id:'delivery_ratio',sample:ratio}]);
  const stopped=send(b);
  assert.equal(stopped.result,'retry');
  assert.equal(stopped.pending,true);
  const db=new DatabaseSync(b+'/queue.db',{readOnly:true});
  let body;
  try{body=JSON.parse(db.prepare('SELECT value FROM spool').get().value).head.body;}finally{db.close();}
  await start();
  assert.equal(send(h).result,'stored');
  // Commit the exact queued request without conveying its receipt to the sender.
  const ack=await api('/collector/v2/batches',{bearer:read('metrics-key'),body});
  assert.equal(ack.status,'stored');
  await delay(Math.max(0,stopped.retryAt-Date.now()+10));
  const replay=send(b);
  assert.equal(replay.result,'duplicate');
  assert.equal(replay.pending,false);
  assert.equal(replay.lastReceipt.sequence,ack.sequence);
  assert.equal(send(b).result,'unchanged');
  const base=list+'/demo-queue/test/';
  const records=await api(base+'resources');
  assert.deepEqual(records.checks.map(c=>c.quality),['partial','no_samples']);
  assert.equal(records.checks[1].value,null);
  assert.equal((await api(base+'diagnostics')).extension.utcPoints.used,2);
  assert.equal((await api(base+'host')).checks.length,5);
  await api(list+'/demo-queue/staging/overview',{expected:404});
  passed('offline queue, process restart, lost receipt, duplicate replay charged once and scoped readback');
  await checkPage('kit readback',async page=>{
    await page.selectOption('#list','demo-queue/test');
    await page.locator('#overview .host .count').getByText('5/5 有效').waitFor();
    await page.locator('#business-metrics .q-no_samples').waitFor();
    assert.doesNotMatch(await page.innerText('#business-metrics'),/%/);
  });
  manage('disable',b);
  const newer={...metrics,sourceFile:file('updated.json')};
  save('next.config',newer);
  manage('upgrade',file('next.config'),b);
  manage('rollback',b);
  manage('enable',b);
  assert.equal(send(b).result,'unchanged');
  manage('disable',b);
  await stop();
  const renewed=operator('renew',instance,policy,manifest,owner,file('new-key'),'1');
  assert.equal(renewed.generation,2);
  assert.equal(renewed.planRevision,approval.planRevision);
  save('rotated.config',{...newer,...credential('new-key'),expires_at:renewed.expiresAt});
  manage('upgrade',file('rotated.config'),b);
  manage('enable',b);
  await start();
  await api('/v2/plans/active',{bearer:read('metrics-key'),expected:401});
  command(cli,'revoke-collector',instance,host.id);
  manage('disable',h);
  save('host-new.config',{...machine,sourceFile:file('next-values.json')});
  manage('upgrade',file('host-new.config'),h);
  manage('enable',h);
  save('next-values.json',{observed_at:Date.now(),values});
  const denied=send(h);
  assert.equal(denied.pending,true);
  assert.equal(denied.enabled,false);
  assert.equal(denied.paused,'http_401');
  job.observed_at=job.last_heartbeat_at=Date.now();
  save('updated.json',[{id:'delivery_job',sample:job}]);
  assert.equal(send(b).lastReceipt.sequence,2);
  assert.equal((await api(base+'diagnostics')).extension.utcPoints.used,3);
  manage('disable',b);
  assert.equal(manage('uninstall',b).result,'removed');
  assert.equal(send(b).result,'removed');
  await stop();
  operator('revoke',instance,'demo-queue',installation,'test');
  passed('configuration rollback, key rotation, revoked host paused with queue retained, business continued and uninstalled');
}
