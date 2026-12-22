import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,generateKeyPairSync,sign} from 'node:crypto';
import {mkdtempSync,rmSync,realpathSync,renameSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {issuer,sample} from '../scripts/release/e039/fixture.mjs';
import {botScope,botBatch,botManifest} from '../tools/monitoring-kit/bot-source.mjs';
import {botReader} from '../tools/monitoring-kit/bot-reader.mjs';
import {botAudience} from '../p0/platform/production.mjs';
import {approvalBytes,digest} from '../p0/platform/activation.mjs';
import {openDualResources} from '../p0/platform/runtime.mjs';
import {PlatformRegistry} from '../p0/platform/registry.mjs';
import {stagePilot,stageBot} from '../deploy/e039/provision.mjs';
import {controlBot,inspectBot} from '../deploy/e049/bot-control.mjs';
import {evidenceCodes} from '../p0/platform/cycle.mjs';

const key=()=>randomBytes(32).toString('hex');
const origin='https://mily.midimily.com:8447';
const row=(id,status='sent',gateway=status)=>({createdAt:0,tenantId:'private',simulation:false,dispatchId:id,status,
  dispatch:{id,tenantId:'private',status:gateway,simulation:false}});
function source(now=Date.now()){
  const until=Math.floor(now/300000)*300000;
  const rows=[row('1'),row('2','failed'),row('3','sending'),row('4','sent','unknown'),{...row('5'),simulation:true}];
  return {scope:botScope,plan:key(),stream:key().slice(0,32),now,until,sequence:1,complete:true,
    authorizedTenants:new Set(['private']),rows:rows.map(r=>({...r,createdAt:until-1}))};
}
test('E049 real automatic deliveries only, strict tenant, bounded window, complete zero samples',()=>{
  const s=source(),r=s.rows[0],batch=botBatch(s);
  assert.deepEqual(batch.events[0].sample.counts,{sent:1,failed:1,unknown:2});
  assert(!/private|dispatch|tenant|simulation/.test(JSON.stringify(batch)));
  assert.deepEqual(botBatch({...s,rows:[]}).events[0].sample.counts,{sent:0,failed:0,unknown:0});
  for(const changes of [{complete:false},{scope:{...botScope,environment:'test'}},{until:s.until-1},
      {rows:[r,r]},{rows:[{...r,dispatch:{...r.dispatch,tenantId:'another'}}]},
      {rows:[{...r,createdAt:s.until}]},{rows:Array(2001).fill(r)},{authorizedTenants:new Set()}])
    assert.throws(()=>botBatch({...s,...changes}));
});
test('E049 source stops before gateway on pressure, overflow, tenant mismatch, duplicates and invalid dates',async()=>{
  const until=1797469200000,window={from:until-300000,until,limit:2001};
  const good={createdAt:new Date(until-1),dispatchId:'unique',status:'sent',simulation:false,run:{tenantId:'one'}};
  let reads=0,lookups=0,ready=true,rows=[good];
  const collect=botReader({tenants:['one'],ready:()=>ready,
    business:{botMonitorDelivery:{findMany:async()=>{reads++;return rows;}}},
    gateway:{wecomBotDispatch:{findMany:async()=>{lookups++;return [];}}}});
  await assert.rejects(collect({...window,limit:5000}));
  ready=false;
  await assert.rejects(collect(window));
  assert.equal(reads,0);
  ready=true;
  for(rows of [Array(2001).fill(good),[good,good],[{...good,run:{tenantId:'other'}}],
               [{...good,createdAt:new Date(until)}],[{...good,createdAt:new Date(NaN)}]]){
    await assert.rejects(collect(window));
  }
  rows=[good];
  const inProgress=collect(window);
  ready=false;
  await assert.rejects(inProgress);
  ready=true;
  rows=[{...good,simulation:true}];
  assert.deepEqual((await collect(window)).rows,[]);
  assert.equal(lookups,0);
  rows=[good];
  assert.equal((await collect(window)).rows[0].dispatch,null);
  assert.equal(lookups,1);
});
test('E049 separate signed collector and reader, stored and duplicate, TTL, quota, independent revocation',async t=>{
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'e049-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const pem=publicKey.export({type:'spki',format:'pem'}),testKey=issuer().pem;
  function signed(bot,plan=key()){
    const at=Date.now()-10000,reader=key(),token=key();
    const approval=bot?{format:1,audience:botAudience,...botScope,subject:'operator',resources:['wecom-bot-notify'],
      manifestSha256:botManifest,planRevision:plan,collectorDigest:digest(token),readerDigest:digest(reader),
      issuedAt:at,expiresAt:at+86400000}:issuer().issue({collector:token,reader,revision:plan}).grant.approval;
    const signature=sign(null,approvalBytes(approval,'production',bot),privateKey).toString('base64');
    return {token,plan,grant:{approval,signature,reader}};
  }
  const s=source(),bot=signed(true,s.plan),pilot=signed(false),destination=join(dir,'resources-bot');
  await assert.rejects(stagePilot({action:'enroll',pem,destination,grant:bot.grant}));
  await assert.rejects(stageBot({action:'enroll',pem,destination,grant:pilot.grant}));
  await stagePilot({action:'enroll',pem,destination:join(dir,'resources-production'),grant:pilot.grant});
  await stageBot({action:'enroll',pem,destination,grant:bot.grant});
  let api=openDualResources({origin},testKey,pem,dir);
  t.after(()=>api?.close());
  async function call(token,data){
    const bytes=data&&Buffer.from(JSON.stringify(data));
    const headers={host:new URL(origin).host,authorization:'Bearer '+token,...(bytes?{
      'content-type':'application/json','content-length':String(bytes.length)}:{})};
    const req=Object.assign(Readable.from(bytes?[bytes]:[]),{method:bytes?'POST':'GET',headers,
      headersDistinct:Object.fromEntries(Object.entries(headers).map(([k,v])=>[k,[v]])),
      url:bytes?'/collector/v2/batches':'/v2/plans/active',socket:{encrypted:true,servername:'mily.midimily.com'}});
    const res={setHeader(){},writeHead(status){this.status=status;},end(raw){this.body=JSON.parse(raw);}};
    await api.handle(req,res,()=>assert.fail());
    return res;
  }
  assert.equal((await call(bot.token)).body.manifest_sha256,botManifest);
  assert.equal((await call(bot.grant.reader)).status,401);
  const data=botBatch(s);
  assert.equal((await call(pilot.token,data)).status,409);
  const shifted=structuredClone(data);
  shifted.events[0].sample.window_end--;
  shifted.events[0].sample.window_start--;
  assert.equal((await call(bot.token,shifted)).status,400);
  let confirmed=false;
  const receipt=await reportBot({
    grant:{...botScope,token:bot.token,plan:bot.plan,manifestSha256:botManifest,
      issuedAt:bot.grant.approval.issuedAt,expiresAt:bot.grant.approval.expiresAt},
    queue:{read:()=>({lastWindow:0,nextSequence:1,stream:s.stream}),
      save:b=>assert.deepEqual(b,data),confirm:(seq,end)=>{assert.equal(seq,1);assert.equal(end,s.until);confirmed=true;}},
    clock:()=>s.now,admitted:()=>true,collect:async()=>s,
    transport:async(url,{headers,body})=>{
      assert.equal(url,origin+(body?'/collector/v2/batches':'/v2/plans/active'));
      assert.equal(headers.authorization,'Bearer '+bot.token);
      const response=await call(bot.token,body&&JSON.parse(body));
      return Response.json(response.body,{status:response.status});
    }
  });
  assert(confirmed);
  assert.equal(receipt.status,'stored');
  assert.equal((await call(bot.token,data)).body.status,'duplicate');
  assert.equal((await call(pilot.token,sample(pilot.plan))).body.status,'stored');
  const q=api.queueEvidence(Date.now()),p=api.botEvidence(Date.now()).point;
  assert.equal(q.remaining,319);
  assert.equal(p.value.ratio,0.25);
  assert.equal(p.quality,'partial');
  const live=inspectBot(destination,pem);
  assert.equal(live.used,1);
  assert.deepEqual(live.window,{end:s.until,received:p.receivedAt,sent:1,failed:1,unknown:2,current:true});
  assert.equal(inspectBot(destination,pem,Date.now()+1000000).window.current,false);
  const codes=evidenceCodes([],q,Date.now(),p);
  assert(codes.includes('bot_failed')&&codes.includes('bot_unknown')&&codes.includes('backlog'));
  assert.equal(api.botEvidence(Date.now()+1000000).point.quality,'expired');
  function remaining({reader,approval}){
    const registry=new PlatformRegistry(join(destination,'platform.sqlite'));
    try{return registry.diagnostics(reader,Date.now(),approval).utcPoints.remaining;}
    finally{registry.close();}
  }
  assert.equal(remaining(bot.grant),319);
  api.close();
  api=null;
  const previous=join(dir,'before-rotation');
  renameSync(destination,previous);
  const renewed=issueBot({key:privateKey,pem,testPem:testKey,previous:bot.grant});
  await stageBot({action:'rotate',source:previous,destination,pem,grant:renewed.activation});
  api=openDualResources({origin},testKey,pem,dir);
  assert.equal((await call(bot.token)).status,401);
  assert.equal((await call(renewed.token)).status,200);
  assert.equal(remaining(renewed.activation),319);
  assert.equal(api.botEvidence(Date.now()).point.quality,'missing');
  renameSync(join(destination,'activation.json'),join(dir,'disabled'));
  assert.equal(api.botEvidence(Date.now()),null);
  assert.equal((await call(renewed.token)).status,403);
  assert.equal(api.queueEvidence(Date.now()).remaining,319);
});

test('E049 registration stages only the new scope, rejects a second enrollment and retains revocation',async t=>{
  const instance=mkdtempSync(join(realpathSync(tmpdir()),'botctl-'));
  t.after(()=>rmSync(instance,{recursive:true,force:true}));
  const {privateKey:key,publicKey}=generateKeyPairSync('ed25519');
  const pem=publicKey.export({type:'spki',format:'pem'}),testPem=issuer().pem;
  const destination=join(instance,'resources-bot');
  const pilot=issuer().issue({}),p=pilot.grant.approval;
  const primary={...pilot.grant,signature:sign(null,approvalBytes(p,'production'),key).toString('base64')};
  await stagePilot({action:'enroll',pem,destination:join(instance,'resources-production'),grant:primary});
  const grant=issueBot({key,pem,testPem,now:Date.now()-30000}).activation;
  const opts={action:'enroll',instance,pem,testPem,grant};
  assert.equal((await controlBot(opts)).validated,true);
  assert.equal((await controlBot({...opts,destination})).state,'configured');
  await assert.rejects(controlBot(opts));
  const next=issueBot({key,pem,testPem,previous:grant}).activation;
  const newer=join(instance,'new');
  assert.equal((await controlBot({...opts,action:'rotate',grant:next,destination:newer})).generation,2);
  renameSync(destination,join(instance,'old'));
  renameSync(newer,destination);
  await assert.rejects(controlBot({...opts,action:'rotate',grant,destination:newer}));
  const off=await controlBot({instance,pem,testPem,action:'revoke',destination:newer});
  assert.equal(off.state,'revoked');
  assert.equal(inspectBot(destination,pem).state,'configured');
});

import {reportBot} from '../tools/monitoring-kit/bot-sender.mjs';
test('E049 sender checks plan before query and replays only the persisted summary after timeout',async()=>{
  const s=source(),pending=[],state={nextSequence:1,stream:s.stream,lastWindow:0};
  let queries=0,active=false;
  const options={clock:()=>s.now,admitted:()=>true,grant:{...botScope,token:key(),plan:s.plan,
    manifestSha256:botManifest,issuedAt:s.now-50000,expiresAt:s.now+900000},
    queue:{read:()=>state,save:b=>state.pending=structuredClone(b),confirm:(seq,t)=>{
      assert.equal(seq,1);state.pending=null;state.lastWindow=t;state.nextSequence++;
    }},
    collect:async ({limit,until})=>{queries++;assert.equal(limit,2001);assert.equal(until,s.until);return s;},
    transport:async(url,options)=>{
      assert.equal(options.redirect,'error');
      if(url.endsWith('/active'))return Response.json({format:1,environment:'production',project_key:'vite-ai',
        manifest_sha256:botManifest,plan_revision:s.plan,base_sha256:null,revision:'1.0.0',state:active?'active':'revoked',reason:null});
      assert(url.endsWith('/collector/v2/batches')&&state.pending);
      pending.push(options.body);
      if(pending.length===1)throw Error('timeout');
      return Response.json({stream_id:s.stream,sequence:1,plan_revision:s.plan,status:'duplicate'});
    }};
  await assert.rejects(reportBot(options));
  assert.equal(queries,0);
  active=true;
  await assert.rejects(reportBot({...options,admitted:()=>false}));
  await assert.rejects(reportBot(options),/timeout/);
  state.pending.events[0].sample.secret='not allowed';
  await assert.rejects(reportBot(options));
  delete state.pending.events[0].sample.secret;
  assert.equal((await reportBot(options)).status,'duplicate');
  assert.equal((await reportBot(options)).status,'already_confirmed');
  assert.equal(queries,1);
  assert.equal(pending.length,2);
  assert.equal(pending[0],pending[1]);
});

import {openBotQueue} from '../tools/monitoring-kit/bot-queue.mjs';
test('E049 on-disk bot queue retains a single batch across exit, enforces CAS and rejects another plan',t=>{
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'e049q-')),s=source(),mask=process.umask(0o077);
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let q;
  try{q=openBotQueue(dir,s.plan,{initialize:true});}finally{process.umask(mask);}
  s.stream=q.read().stream;
  const batch=botBatch(s);
  q.save(batch);
  assert.throws(()=>q.save(batch));
  q.close();
  assert.throws(()=>openBotQueue(dir,key()));
  q=openBotQueue(dir,s.plan);
  try{
    assert.deepEqual(q.read().pending,batch);
    assert.throws(()=>q.confirm(2,s.until));
    q.confirm(1,s.until);
    assert.deepEqual(q.read(),{stream:s.stream,nextSequence:2,lastWindow:s.until,pending:null});
    assert.throws(()=>q.save(batch));
  }finally{q.close();}
});

import {issueBot} from '../scripts/release/e049/authority.mjs';
import {verifyBotGrant} from '../tools/monitoring-kit/bot-grant.mjs';
test('E049 bot renewal keeps plan and quota, changes both identities, refuses test issuer and revokes separately',async t=>{
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'bot-rotation-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const {privateKey:key,publicKey}=generateKeyPairSync('ed25519');
  const pem=publicKey.export({type:'spki',format:'pem'}),testPem=issuer().pem;
  assert.throws(()=>issueBot({key,pem,testPem:pem}));
  const initial=issueBot({key,pem,testPem,now:Date.now()-30000});
  assert.throws(()=>verifyBotGrant({...initial,pem}));
  assert(!('reader' in initial.grant));
  const source=join(dir,'first'),destination=join(dir,'second');
  await stageBot({action:'enroll',destination:source,pem,grant:initial.activation});
  const next=issueBot({key,pem,testPem,previous:initial.activation});
  assert.equal(initial.grant.approval.planRevision,next.grant.approval.planRevision);
  assert.notEqual(next.token,initial.token);
  assert.notEqual(next.activation.reader,initial.activation.reader);
  assert.equal((await stageBot({action:'rotate',source,destination,pem,grant:next.activation})).generation,2);
  const off=await stageBot({action:'revoke',source:destination,destination:join(dir,'off'),pem});
  assert.equal(off.enabled,false);
});
