// Called only from the disposable localhost harness. Never targets a configured site.
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {createProposal} from '../../tools/monitoring-kit/exchange.mjs';
import {matchBatchReceipt} from '../../tools/monitoring-kit/batch.mjs';
import {openHostPool} from '../../p0/collector/host-pool.mjs';

export async function coexistence({cli,instance,release,file,example,read,save,command,operator,start,stop,api,list,
  hostPath,batchPath,accounts,checkPage,passed,root}){
  const fixture=id=>JSON.parse(readFileSync(example(id)));
  for(const name of ['job.sample','ratio.sample'])save(name+'.json',fixture(name));
  const host=JSON.parse(readFileSync(join(root,'docs/integration/wire/host.json')));
  const owner=file('keys/owner.pem');
  const scopes=[];
  for(const businessId of ['demo-queue','demo-other'])for(const environment of ['test','staging']){
    const index=scopes.length,label=businessId+'-'+environment;
    const subject=index===3?'viewer':'operator';
    const spec={...fixture('product'),businessId,environment,subject,name:businessId};
    save(label+'.json',spec);
    operator('register',instance,file(label+'.json'));
    save(label+'.manifest.json',{...fixture('manifest'),project_key:businessId});
    const manifest=file(label+'.manifest.json');
    const proposal=createProposal(environment,'-',manifest);
    save(label+'.policy.json',{...fixture('policy'),subject,environment,businessId,installationId:label+'-metrics',
      manifestSha256:proposal.manifest_sha256});
    const policy=file(label+'.policy.json');
    const approval=operator('approve',instance,policy,manifest,owner,file(label+'.metrics'));
    const key=read(label+'.metrics'),ids=index===0?['queue-east','queue-west']:[label+'-node'];
    const hosts=ids.map(id=>{
      save(id+'.host.json',{...fixture('host'),businessId,environment,id});
      command(cli,'install-collector',instance,file(id+'.host.json'),file(id+'.key'));
      return {id,key:read(id+'.key')};
    });
    scopes.push({businessId,environment,proposal,approval,policy,manifest,key,hosts,index,
      base:list+'/'+businessId+'/'+environment+'/'});
  }
  const [a,b,c,d]=scopes,[east,west]=a.hosts;
  const path=(scope,node,kind)=>scope.base+'installations/'+node.id+'/'+kind;
  const view=(scope,node,kind='overview')=>api(path(scope,node,kind));
  const send=(node,body,expected=200)=>api(hostPath,{body,bearer:node.key,expected});
  const post=(scope,body,expected=200)=>api(batchPath,{body,bearer:scope.key,expected});
  await start();
  const now=Date.now()-6000;
  const point=(sequence,cpu=.12)=>({...host,sequence,observed_at:now+sequence,values:{...host.values,cpu}});
  const metrics=(s,sequence=1)=>({schema_version:2,stream_id:host.stream_id,plan_revision:s.approval.planRevision,
    sequence,events:JSON.parse(s.proposal.manifest_json).definitions.map((def,i)=>({
      definition_id:def.id,definition_version:def.version,resource_key:def.resource,
      sample:{...s.proposal.samples[i],observed_at:now+sequence,...(i?
        {window_start:now+sequence-900000,window_end:now+sequence,counts:{sent:s.index+1,failed:1,unknown:0}}:
        {last_heartbeat_at:now+sequence,backlog:s.index+1})}
    }))});
  const rows=(await api(list)).businesses;
  assert.equal(rows.length,3);
  assert.deepEqual(rows.find(x=>x.id==='demo-queue'&&x.environment==='test').installations.map(h=>h.id),[east.id,west.id]);
  await api(a.base+'overview',{expected:409});
  for(const url of [path(b,east,'host'),path(c,east,'diagnostics'),path(a,b.hosts[0],'trends/1h'),
    path(d,d.hosts[0],'overview'),d.base+'resources'])await api(url,{expected:404});
  await post(b,metrics(a),409);
  await post(c,metrics(a),409);
  await send(east,{...point(1),installationId:west.id},400);
  passed('two products and two environments, ungranted and ambiguous reads denied');

  await Promise.all(scopes.map(async s=>{
    const active=await api('/v2/plans/active',{bearer:s.key});
    assert.equal(active.environment,s.environment);
    const batch=metrics(s),receipt=await post(s,batch);
    matchBatchReceipt(batch,receipt);
    assert.equal(receipt.status,'stored');
    for(const node of s.hosts)assert.equal((await send(node,point(1,node===east ? .12 : node===west ? .82 : .22+s.index/10))).status,'stored');
  }));
  for(const s of [a,b,c]){
    const {checks}=await api(s.base+'resources');
    assert.equal(checks[1].value.ratio,(s.index+1)/(s.index+2));
  }
  assert.equal((await view(a,east)).checks[0].value,.12);
  assert.equal((await view(a,west)).checks[0].value,.82);
  const login=account=>api('/monitor/api/login',{body:account,session:null});
  await login(accounts[1]);
  assert.deepEqual((await api(list)).businesses.map(r=>r.id+'/'+r.environment),['demo-other/staging']);
  assert.equal((await api(d.base+'resources')).checks[1].value.ratio,.8);
  await api(a.base+'resources',{expected:404});
  await api(path(a,west,'overview'),{expected:404});
  await login(accounts[0]);
  passed('five hosts, four plans, identical resource names and sequences, two viewer grants');
  await checkPage('host and environment selection',async page=>{
    await page.selectOption('#list','demo-queue/test');
    await page.selectOption('#installation','queue-west');
    await page.locator('#overview .host .measured').getByText('82.0%').waitFor();
    await page.selectOption('#installation','queue-east');
    await page.locator('#overview .host .measured').getByText('12.0%').waitFor();
    await page.click('#diagnostics');
    await page.getByText(/热数据 1 条/).waitFor();
    await page.selectOption('#list','demo-queue/staging');
    await page.locator('#overview .host .measured').getByText('32.0%').waitFor();
    assert.equal(await page.locator('#installation option').count(),1);
    for(const width of [1280,390,320]){
      await page.setViewportSize({width,height:840});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    }
  });

  // Authenticated duplicate traffic counts toward this one writer's rate, not its daily points.
  for(let i=0;i<58;i++)assert.equal((await post(a,metrics(a))).status,'duplicate');
  await post(a,metrics(a),429);
  const task=s=>({...metrics(s,2),events:metrics(s,2).events.slice(0,1)});
  assert.equal((await post(b,task(b))).status,'stored');
  for(let i=0;i<118;i++)assert.equal((await send(east,point(1))).status,'duplicate');
  await send(east,point(1),429);
  assert.equal((await send(west,point(2,.81))).status,'stored');
  assert.equal((await view(a,east,'diagnostics')).extension.utcPoints.used,2);
  passed('independent v1 and v2 rate limits, other writers still store new data');
  await stop();

  // Accelerate only the storage path while the HTTP service is stopped.
  // The first and last samples and all post-restore probes use the real HTTPS listener.
  const pool=openHostPool(instance);
  const before=performance.now();
  try{
    for(let n=2;n<=5121;n++){
      assert.equal(pool.accept(east.key,point(n)).status,'stored');
      if([1024,1025,5121].includes(n)){
        const live=pool.select(a,east.id).read({businessId:a.businessId,environment:a.environment});
        assert.equal(live.checks[0].observedAt,now+n);
      }
    }
  }finally{pool.close();}
  const replayMs=Math.round(performance.now()-before);
  await start();
  const evidence=(await view(a,east,'diagnostics')).streams[0];
  assert.equal(evidence.archive.blocks,9);
  assert.equal(evidence.rows+evidence.archive.archived,5121);
  assert.equal((await send(east,point(1))).status,'duplicate');
  await send(east,point(1,.59),409);
  assert.equal((await send(east,point(5122,.31))).status,'stored');
  const history=async node=>(await view(a,node,'trends/1h')).groups;
  const [eastHistory,westHistory]=await Promise.all([history(east),history(west)]);
  assert.ok(eastHistory[0].series[0].points.some(p=>p?.value===.12));
  assert.ok(westHistory[0].series[0].points.some(p=>p?.value===.81));
  assert.equal(eastHistory.length,3);
  passed('5121 samples, nine transactional archive blocks, retained evidence and replay protection');
  await stop();

  const alternate=command('scripts/p0/alpha-build.mjs','--beta-test',file('keys/verify.pem'));
  const run=(...args)=>command(cli,...args);
  run('switch',instance,alternate.directory,file('before-switch'));
  await start(instance,alternate);
  assert.equal((await view(a,east)).checks[0].value,.31);
  run('revoke-collector',instance,west.id);
  await send(west,point(3),401);
  assert.deepEqual(await history(west).then(groups=>groups.map(g=>g.label.includes('delivery-job'))),[true,true]);
  assert.equal((await send(east,point(5123,.32))).status,'stored');
  await stop();
  run('switch',instance,release.directory,file('before-return'));
  run('rotate-collector',instance,east.id,file('next-host'));
  const newEast={id:east.id,key:read('next-host')};
  const renewed=operator('renew',instance,a.policy,a.manifest,owner,file('next-metrics'),'1');
  assert.equal(renewed.generation,2);
  assert.equal(renewed.planRevision,a.approval.planRevision);
  const nextA={...a,key:read('next-metrics')};
  await start();
  await send(east,point(5124),401);
  await send(west,point(3),401);
  await post(a,metrics(a),401);
  assert.equal((await post(nextA,metrics(a))).status,'duplicate');
  assert.equal((await view(a,newEast,'diagnostics')).extension.utcPoints.used,2);
  assert.equal((await send(newEast,point(5124,.33))).status,'stored');
  assert.equal((await view(a,west)).source.state,'revoked');
  passed('compatible switch and return, revocation preserved, both credentials rotated');
  await stop();
  const refused=(...args)=>assert.throws(()=>run(...args),e=>e.status===1&&String(e.stderr).includes('Stale checkpoint'));
  refused('restore',file('before-switch'),file('obsolete'),release.directory);
  assert.equal(existsSync(file('obsolete')),false);
  assert.equal(operator('pause',instance,a.businessId,a.environment,'all','0','review').epoch,1);
  run('snapshot',instance,file('checkpoint'));
  assert.deepEqual(operator('status',instance,a.businessId,a.environment).holds,['all']);
  const {measured,capacityValidated}=command('scripts/beta/capacity.mjs',instance);
  assert.equal(capacityValidated,false);
  assert.equal(measured.hosts,5);
  assert.equal(measured.plans,4);
  assert.ok(measured.totalBytes>measured.otherBytes&&measured.otherBytes>0);
  assert.equal(measured.projection.mainMiB,600);
  assert.doesNotMatch(JSON.stringify(measured),/demo-|queue-|sqlite/);
  passed('offline inventory after snapshot measured five hosts and four plans without exposing product names');
  const recovered=file('recovered'),recoveryStart=performance.now();
  run('restore',file('checkpoint'),recovered,release.directory);
  await start(recovered);
  const recoveryMs=Math.round(performance.now()-recoveryStart);
  assert.throws(()=>operator('status',instance,a.businessId,a.environment));
  await send(newEast,point(5125,.34),403);
  await post(nextA,task(a),403);
  assert.equal((await post(b,task(b))).status,'duplicate');
  assert.deepEqual(operator('status',recovered,a.businessId,a.environment).holds,['all']);
  assert.deepEqual(operator('resume',recovered,a.businessId,a.environment,'all','1').holds,[]);
  passed('checkpoint preserved platform hold, isolated staging and retired the old operator scope');
  assert.equal((await view(a,newEast)).checks[0].value,.33);
  assert.equal((await send(newEast,point(1))).status,'duplicate');
  await send(newEast,point(1,.59),409);
  await send(west,point(3),401);
  await post(a,metrics(a),401);
  assert.equal((await send(newEast,point(5125,.34))).status,'stored');
  assert.equal((await view(a,newEast)).checks[0].value,.34);
  assert.equal((await post(nextA,task(a))).status,'stored');
  assert.equal((await post(b,task(b))).status,'duplicate');
  assert.equal((await view(a,newEast,'diagnostics')).extension.utcPoints.used,3);
  assert.ok((await history(newEast))[0].series[0].points.some(p=>p?.value===.33));
  await stop();
  refused('restore',file('checkpoint'),file('replayed'),release.directory);
  assert.equal(existsSync(file('replayed')),false);
  passed('one-time cold restore, new host and business receipts, stale and repeated restores refused');
  console.log(JSON.stringify({replayMs,recoveryMs,measured,samples:5125,blocks:9,alternate:alternate.buildId}));
}
