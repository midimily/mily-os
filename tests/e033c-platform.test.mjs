import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,realpathSync,writeFileSync,chmodSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes,createHash} from 'node:crypto';
import {Observer} from '../p0/platform/observer.mjs';
import {relay} from '../p0/platform/notifications.mjs';
import {PlatformRegistry} from '../p0/platform/registry.mjs';
import {dashboard} from '../p0/platform/dashboard.mjs';
import {createProposal} from '../tools/monitoring-kit/exchange.mjs';
import {snapshotPlatform,restorePlatform} from '../p0/platform/recovery.mjs';
import {seal,open} from '../scripts/release/e033c/seal.mjs';
import {CostLedger,USD,MONTHLY_LIMIT} from '../p0/analysis/cost.mjs';
import {openaiAnalysis} from '../p0/analysis/openai.mjs';
import {platformAnalysis} from '../p0/analysis/platform.mjs';

const example=name=>'docs/integration/examples/vite-ai.'+name+'.json';
const wire=()=>JSON.parse(readFileSync('docs/integration/wire/batch.json'));
const now=wire().events[0].sample.observed_at;
const scope={businessId:'vite-ai',environment:'test',installationId:'isolated',resources:['approval-notice','second-resource']};
const prices={enabled:true,model:'fixture-2026-10-01',validUntil:now+120000,inputRate:500,outputRate:1000,
  dailyCalls:50,inputCeiling:8192,scopes:[scope]};
const temp=t=>{
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'e033c-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
};
function setup(t,two=false) {
  let time=now;
  const clock=()=>time,dir=temp(t),file=join(dir,'registry.sqlite');
  const db=new PlatformRegistry(file,{clock});
  const ledger=new CostLedger(join(dir,'cost.sqlite'));
  t.after(()=>{db.close();ledger.close();});
  const k=db.enroll({businessId:scope.businessId,environment:scope.environment,installationId:'isolated',
    maxSeries:16,maxDailyPoints:3000,ttlMs:180000,sources:[
      {resource:'approval-notice',alias:'approval_summary',template:'task.v1',minimumSeconds:60},
      {resource:'approval-notice',alias:'notification_windows',template:'ratio.v1',minimumSeconds:900},
      {resource:'second-resource',alias:'notification_windows',template:'ratio.v1',minimumSeconds:900}
    ]});
  const q=createProposal('test','-',example('manifest'));
  if(two) {
    const m=JSON.parse(q.manifest_json);
    m.resources.push({...m.resources[0],key:'second-resource'});
    m.definitions[1].resource=q.samples[1].resource_key='second-resource';
    q.manifest_json=JSON.stringify(m);
    q.manifest_sha256=createHash('sha256').update(q.manifest_json).digest('hex');
  }
  const proposal=db.propose(k.publisher,q);
  const data=wire();
  data.plan_revision=db.decide(k.reviewer,proposal.manifest_sha256,'approve').plan_revision;
  if(two) data.events[1].resource_key=data.events[1].sample.resource_key='second-resource';
  db.accept(k.collector,data,time);
  const rotate=(role,resources)=>db.issue('isolated',role,{action:'rotate',generation:1,ttlMs:60000,resources});
  return {dir,file,db,ledger,k,rotate,data,clock,tick:ms=>time+=ms};
}

test('resource grants restrict SQL projection, dynamic cards, analysis and the complete write batch',t=>{
  const {db,k,rotate,data}=setup(t,true);
  assert.equal(db.read(k.reader,now).coverage.expected,2);
  const selected=['approval-notice'];
  assert.throws(()=>rotate('reader',['foreign']),/resource_denied/);
  const reader=rotate('reader',selected), analyst=rotate('analyst',selected);
  assert.throws(()=>db.read(k.reader,now),/unauthorized/);
  assert.throws(()=>db.reception(reader,now),/resource_denied/);
  assert.equal(db.read(reader,now).coverage.expected,1);
  assert.equal(db.explain(analyst,now).coverage.expected,1);
  const html=dashboard(db.dashboard(reader,now));
  assert.match(html,/审批提醒/);
  assert.doesNotMatch(html,/notice_send|second-resource|投递率|<script/i);
  const collector=rotate('collector',selected);
  assert.throws(()=>db.accept(collector,{...data,sequence:2},now+1),/resource_denied/);
  assert.throws(()=>db.accept(k.collector,data,now+1),/unauthorized/);
  const allowed={...data,events:[data.events[0]],sequence:2};
  assert.equal(db.accept(collector,allowed,now+1).status,'stored');
  assert.equal(db.accept(collector,allowed,now+2).status,'duplicate');
  assert.throws(()=>rotate('collector',selected),/grant_conflict/);
  assert(!JSON.stringify(db.grantHistory('isolated','collector')).includes(collector));
});

test('authorization expiry uses server clock, survives reopen and cannot be bypassed with sample times',t=>{
  const {db,k,rotate,tick,file,clock,data}=setup(t,true);
  const reader=rotate('reader',['second-resource']);
  rotate('collector',['approval-notice']);
  const r=new PlatformRegistry(file,{clock});
  try {
    assert.equal(r.read(reader,now).checks[0].definitionId,'notice_send');
    tick(60000);
    assert.throws(()=>r.read(reader,now),/unauthorized/);
    assert.throws(()=>r.accept(k.collector,data,now),/unauthorized/);
    assert.throws(()=>db.explain(k.analyst,now),/grant_revoked/);
    assert.throws(()=>db.issue('isolated','reader',{generation:2,action:'grant'}),/grant_conflict/);
    assert.equal(db.revoke('isolated','reader'),1);
    assert.throws(()=>db.issue('isolated','reader',{generation:3,action:'rotate'}),/grant_conflict/);
  } finally {r.close();}
});

test('isolated v2 restore requires explicit re-issuance, preserves original usage and no pending rights',async t=>{
  const {file,dir,db,k,clock}=setup(t);
  const saved=await snapshotPlatform(file,dir);
  const restored=await restorePlatform(saved.dir,saved.pin,dir);
  const copy=new PlatformRegistry(join(restored.dir,'platform.sqlite'),{clock});
  try {
    assert.throws(()=>copy.read(k.reader),/unauthorized/);
    const reader=copy.issue('isolated','reader',{generation:1,action:'grant'});
    const reception=copy.reception(reader,now);
    assert.equal(reception.registration,'revoked');
    assert.equal(reception.utcPoints.used,2);
    assert.equal(copy.read(reader,now).checks[0].evidenceId,db.read(k.reader,now).checks[0].evidenceId);
    assert.throws(()=>db.read(reader),/unauthorized/);
  } finally {copy.close();}
});

test('dashboard follows approved definition changes, escapes labels and never shows missing results as healthy',t=>{
  const {db,k}=setup(t);
  const q=createProposal('test',example('manifest'),example('changed'));
  const pending=db.propose(k.publisher,q);
  assert.match(dashboard(db.dashboard(k.reader,now)),/实际投递率/);
  db.decide(k.reviewer,pending.manifest_sha256,'approve');
  const view=db.dashboard(k.reader,now);
  assert.equal(view.checks[1].quality,'missing');
  view.checks[0].name='<script>test</script>';
  const html=dashboard(view);
  assert.match(html,/逐条投递率/);
  assert.match(html,/尚无证据/);
  assert.match(html,/业务健康未知/);
  assert.doesNotMatch(html,/<script>|实际投递率/);
});

test('AES-GCM cold archive detects tampering, truncation, wrong key and header changes',()=>{
  const secret=randomBytes(32), data=randomBytes(1024);
  const blob=seal(data,secret);
  assert.deepEqual(open(blob,secret),data);
  assert.throws(()=>open(blob,randomBytes(32)));
  assert.throws(()=>open(blob.subarray(0,-5),secret));
  for(const offset of [0,13,120,blob.length-1]) {
    const copy=Buffer.from(blob);
    copy[offset]^=32;
    assert.throws(()=>open(copy,secret));
  }
});

test('outbox survives restart, fails over once, uses stable IDs and orders recovery',async t=>{
  const file=join(temp(t),'observer.sqlite');
  const watch=()=>new Observer(file,'entry',{notifications:true});
  const a=watch();
  a.record('deadline',now);
  const event=a.record('https_failed',now+60000).event;
  a.record('page_match',now+120000);
  a.record('page_match',now+180000);
  a.close();
  const b=watch(),c=watch(),sent=[];
  t.after(()=>{b.close();c.close();});
  assert.equal((await b.flush(async(ch,e)=>{
    sent.push([ch,e.id]);
    assert.equal(await c.flush(()=>true,now+180001),null);
    return ch==='backup';
  },now+180000)).channel,'backup');
  await c.flush((ch,e)=>{sent.push([ch,e.id]);return true;},now+180005);
  assert.deepEqual(sent,[['primary',event.id+'.opened'],['backup',event.id+'.opened'],['backup',event.id+'.recovered']]);
  assert.equal(await c.flush(()=>true,now+180006),null);
});

test('no ACK is never success, attempts are bounded and relay credentials cannot be shared',async t=>{
  const ob=new Observer(':memory:','entry',{notifications:true});
  t.after(()=>ob.close());
  ob.record('deadline',now);
  ob.record('deadline',now+60000);
  let calls=0;
  const send=()=>{calls++;throw Error('timeout');};
  for(const delta of [60000,120000,240000,480000]) await ob.flush(send,now+delta);
  assert.equal(calls,6);
  assert.equal(ob.status(now+480001).notification.state,'unconfirmed');
  const route={origin:'https://example.invalid',token:'a'.repeat(32)};
  assert.throws(()=>relay({primary:route,backup:route}),/distinct_relays/);
  assert.throws(()=>relay({primary:{...route,origin:'http://example.invalid'},backup:route}),/invalid_relay/);
});

function reply(request,edit=()=>{}) {
  const body=JSON.parse(request.body), [finding]=JSON.parse(body.input);
  const response={model:body.model,status:'completed',usage:{input_tokens:200,output_tokens:30,total_tokens:230},
    output:[{type:'message',role:'assistant',status:'completed',content:[
      {type:'output_text',text:JSON.stringify({priority:[finding.ref]})}]}]};
  edit(response);
  return Response.json(response);
}
function configure(t,overrides={}) {
  const c=setup(t);
  const write=(name,value)=>writeFileSync(join(c.dir,name+'.json'),JSON.stringify(value),{mode:0o600});
  write('policy',prices);
  write('openai',{apiKey:'sk-'+'t'.repeat(24)});
  const calls=[];
  const service=platformAnalysis(c.db,c.dir,{clock:c.clock,transport:(url,opts)=>{
    calls.push({url,opts});
    return reply(opts);
  },...overrides});
  t.after(()=>service.close());
  return {...c,service,calls,write};
}

test('OpenAI platform-only ranking requires approval and returns only authorized references and token cost',async t=>{
  const {service,k,calls,write,db}=configure(t);
  assert.equal((await service.session(k.reader)()).status,'local_only');
  write('policy',{...prices,enabled:false});
  assert.equal((await service.session(k.analyst)()).status,'local_only');
  write('policy',{...prices,scopes:[{...scope,environment:'production'}]});
  assert.equal((await service.session(k.analyst)()).status,'local_only');
  assert.equal(calls.length,0);
  write('policy',prices);
  const rank=service.session(k.analyst);
  const result=await rank();
  assert.equal(result.status,'ranked');
  assert.equal(result.costNanoUsd,130000);
  assert.equal(result.priority[0].evidenceId,db.read(k.reader,now).checks[1].evidenceId);
  assert.equal((await rank()).cached,true);
  assert.equal(calls.length,1);
  const {url,opts}=calls[0];
  assert.equal(url,'https://api.openai.com/v1/responses');
  assert.equal(opts.redirect,'error');
  assert.doesNotMatch(opts.body,/approval|vite-ai|notice_send|sk-|isolated|evidenceId|observed_at/);
  const body=JSON.parse(opts.body);
  assert.equal(body.store,false);
  assert.deepEqual(body.tools,[]);
  assert.equal(body.text.format.strict,true);
  assert.equal(body.max_output_tokens,256);
  assert.equal(service.operatorStatus().committedNanoUsd,130000);
  write('policy',{...prices,enabled:false});
  assert.equal((await rank()).status,'local_only');
  assert.equal(calls.length,1);
});

test('usage remains charged after a mid-flight revocation or malformed ranking, AI never replays actions',async t=>{
  for(const failure of ['revoke','invented','refusal']) {
    const {service,k,db}=configure(t,{transport:(_url,opts)=>reply(opts,r=>{
      if(failure==='revoke') db.revoke('isolated','analyst');
      if(failure==='invented') r.output[0].content[0].text='{"priority":["foreign"],"action":"restart"}';
      if(failure==='refusal') r.output[0].content=[{type:'refusal'}];
    })});
    const result=await service.session(k.analyst)();
    assert.equal(result.status,'local_only');
    assert.doesNotMatch(JSON.stringify(result),/restart|foreign/);
    assert.equal(service.operatorStatus().committedNanoUsd,130000);
    assert.equal(service.operatorStatus().pending,false);
  }
});

test('unknown provider usage holds spending across restart and month rollover, core reads still work',async t=>{
  const {service,dir,db,k}=configure(t,{transport:(_url,opts)=>reply(opts,r=>{delete r.usage;})});
  assert.equal((await service.session(k.analyst)()).status,'local_only');
  assert.equal(service.operatorStatus().pending,true);
  assert.equal(db.read(k.reader,now).checks.length,2);
  const other=new CostLedger(join(dir,'cost.sqlite'));
  try {
    const later=now+32*86400000;
    assert.equal(other.status(later).pending,true);
    assert.throws(()=>other.budget('other',{...prices,validUntil:later+1}).reserve('a'.repeat(64),later),/blocked/);
  } finally {other.close();}
});

test('platform reserves worst case before dispatch, 100 USD UTC cap shared across scopes and concurrent openers',t=>{
  const {ledger,dir}=setup(t);
  const second=new CostLedger(join(dir,'cost.sqlite'));
  t.after(()=>second.close());
  // Artificial rates chosen so each worst-case hold is exactly 50 USD.
  const policy={...prices,inputRate:6_000_000,outputRate:3_312_500,validUntil:now+40*86400000};
  const a=ledger.budget('a',policy),b=second.budget('b',policy);
  const id=n=>String(n).repeat(64);
  const usage={input:8192,output:256};
  assert.equal(MONTHLY_LIMIT,100*USD);
  a.reserve(id(1),now);
  assert.throws(()=>b.reserve(id(2),now),/blocked/);
  assert.equal(a.settle(id(1),usage),50*USD);
  assert.throws(()=>b.reserve(id(1),now),/blocked/);
  b.reserve(id(2),now+1);
  assert.equal(b.settle(id(2),usage),50*USD);
  assert.equal(ledger.status(now).remainingNanoUsd,0);
  assert.throws(()=>a.reserve(id(3),now+86400000),/budget_exhausted/);
  const next=now+32*86400000;
  a.reserve(id(3),next);
  assert.throws(()=>a.settle(id(3),{input:8193,output:0}),/unverified_usage/);
  assert.equal(second.status(next).pending,true);
});

test('price expiry, unsafe key permissions, unprovisioned ledger and switch-off all fail closed',async t=>{
  const {dir,db,service,k,calls,tick}=configure(t);
  const pending=service.session(k.analyst);
  tick(120000);
  assert.equal((await pending()).status,'local_only');
  assert.equal(service.operatorStatus().calls,0);
  assert.throws(()=>platformAnalysis(db,temp(t)),/ENOENT/);
  assert.equal((await openaiAnalysis({})()).status,'local_only');
  tick(-120000);
  chmodSync(join(dir,'openai.json'),0o640);
  assert.equal((await pending()).status,'local_only');
  assert.equal(service.operatorStatus().calls,0);
  assert.equal(calls.length,0);
});

import {IdentityStore} from '../p0/identity/store.mjs';
import {monitoringConsole} from '../p0/platform/console.mjs';
import {spawnSync} from 'node:child_process';
test('the real identity store fences resources and revocation during a provider response',async t=>{
  const identity=new IdentityStore(join(temp(t),'identity.sqlite'));
  t.after(()=>identity.close());
  const locator={businessId:'vite-ai',environment:'test'};
  identity.enroll({subjects:['first','second'],businesses:[{id:'vite-ai',environment:'test',name:'test'}],
    grants:['first','second'].map(subject=>({...locator,subject}))});
  const login=id=>identity.redeem(identity.issue(id,id+':'+randomBytes(32).toString('base64'))).token;
  const token=login('first'),other=login('second');
  const {db,k,service,clock}=configure(t,{transport:(_url,opts)=>{
    identity.revoke('first',locator);return reply(opts);
  }});
  const binding={...scope,subject:'first',reader:k.reader,analyst:k.analyst};
  const ui=monitoringConsole({identity,registry:db,analysis:service,bindings:[binding],clock});
  assert.match(ui.view(token,locator),/投递率/);
  assert.throws(()=>ui.view(other,locator),e=>e.status===403);
  assert.throws(()=>ui.view(token,{...locator,environment:'production'}),e=>e.status===404);
  const narrow=monitoringConsole({identity,registry:db,bindings:[{...binding,resources:['approval-notice']}],clock});
  assert.throws(()=>narrow.view(token,locator),e=>e.status===403);
  await assert.rejects(ui.rank(token,locator),e=>[401,404,409].includes(e.status));
  assert.equal(service.operatorStatus().committedNanoUsd,130000);
  assert.throws(()=>ui.view(token,locator));
});

test('an independent process cannot spend the same monthly budget again',t=>{
  const {dir,ledger}=setup(t);
  const policy={...prices,inputRate:12_000_000,outputRate:6_625_000};
  const a=ledger.budget('a',policy);
  const id='b'.repeat(64);
  a.reserve(id,now);
  assert.equal(a.settle(id,{input:8192,output:256}),100*USD);
  const child=spawnSync(process.execPath,['--input-type=module','-e',`
    import {CostLedger} from './p0/analysis/cost.mjs';
    import {readFileSync} from 'node:fs';
    const {file,policy,now}=JSON.parse(readFileSync(0));
    const db=new CostLedger(file,{existing:true});
    try {db.budget('b',policy).reserve('a'.repeat(64),now);}
    catch(e) {if(e.message!=='budget_exhausted') throw e;console.log('refused');}
    finally {db.close();}
  `],{input:JSON.stringify({file:join(dir,'cost.sqlite'),policy,now}),timeout:10000});
  assert.equal(child.status,0);
  assert.equal(child.stdout.toString().trim(),'refused');
});

test('optional daily spend and request quotas can tighten but cannot raise the monthly ceiling',t=>{
  const {ledger}=setup(t);
  const daily=ledger.budget('a',{...prices,dailyLimitNanoUsd:100});
  assert.throws(()=>daily.reserve('a'.repeat(64),now),/budget_exhausted/);
  assert.throws(()=>ledger.budget('a',{...prices,dailyLimitNanoUsd:101*USD}),/invalid_daily_cap/);
  const first=ledger.budget('a',{...prices,dailyCalls:1});
  first.reserve('a'.repeat(64),now);
  first.settle('a'.repeat(64),{input:30,output:1});
  assert.throws(()=>first.reserve('b'.repeat(64),now),/budget_exhausted/);
  assert.equal(ledger.status(now).todayNanoUsd,16000);
});

test('failed local credential persistence rolls back rotation and its audit in the same transaction',t=>{
  const {db,k}=setup(t);
  assert.throws(()=>db.issue('isolated','reader',{generation:1,action:'rotate'},()=>{throw Error('no_space');}),/no_space/);
  assert.equal(db.grantHistory('isolated','reader')[0].generation,1);
  assert.equal(db.read(k.reader,now).checks.length,2);
});

test('OpenAI operator receives one warning even for a refused answer with billable usage',async t=>{
  const warnings=[];
  const {service,k,write}=configure(t,{onBudgetWarning:w=>warnings.push(w),transport:(_url,req)=>reply(req,r=>{
    r.usage={input_tokens:8000,output_tokens:0,total_tokens:8000};
    r.output[0].content=[{type:'refusal'}];
  })});
  write('policy',{...prices,inputRate:7_500_000});
  const result=await service.session(k.analyst)();
  assert.equal(result.status,'local_only');
  assert.equal(warnings.length,1);
  assert.equal(service.operatorStatus().warningActive,true);
  assert.equal(service.operatorStatus().budgetChannelsConfigured,false);
  assert.doesNotMatch(JSON.stringify([result,warnings]),/vite-ai|isolated|approval-notice|sk-/);
  assert.doesNotMatch(JSON.stringify(result),/budget|warning|60000000000/);
});

test('E036 diagnostics omit all installation totals and hidden series for a restricted reader',t=>{
  const {db,k,rotate,data}=setup(t,true);
  const active=db.status(k.collector);
  const approval={...scope,planRevision:active.plan_revision,manifestSha256:active.manifest_sha256,
    expiresAt:now+60000};
  const all=db.diagnostics(k.reader,now,approval);
  assert.equal(all.utcPoints.used,2);
  assert.equal(all.series.length,2);
  assert.throws(()=>db.diagnostics(k.reader,now,{...approval,environment:'production'}),/scope_denied/);
  const limited=rotate('reader',['approval-notice']);
  const result=db.diagnostics(limited,now,approval);
  assert.equal(result.series.length,1);
  assert.doesNotMatch(JSON.stringify(result),/second-resource|notice_send|投递率|utcPoints|lastStoredAt|planRevision|value/);
  assert.throws(()=>db.diagnostics(k.reader,now,approval),/unauthorized/);
  db.revoke('isolated','collector');
  assert.equal(db.diagnostics(limited,now,approval).series[0].state,'revoked');
});
