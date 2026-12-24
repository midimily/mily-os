import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {existsSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {IdentityStore} from '../p0/identity/store.mjs';
import {DatabaseSync} from 'node:sqlite';
import {registerProduct,prepareRenewal} from '../p0/beta/operator.mjs';
import {changeIntake,managerAccess} from '../p0/beta/intake.mjs';
import {inspectProduct} from '../p0/beta/inspection.mjs';
import {previewInvitation} from '../p0/beta/invite.mjs';
import {issueInvitation,readInvitation,withdraw} from '../p0/beta/invite.mjs';
import {openCatalog} from '../p0/beta/catalog.mjs';
import {buildKit} from '../scripts/beta/kit.mjs';
import {createProposal} from '../tools/monitoring-kit/exchange.mjs';

const origin='https://localhost:8844',scope={businessId:'demo-queue',environment:'staging'};
const registration={...scope,name:'<script>untrusted</script>',subject:'developer',reviewer:'reviewer'};
const proposal=createProposal('staging','-','docs/integration/beta/manifest.json');
function setup(t){
  const instance=realpathSync(mkdtempSync(join(tmpdir(),'mily-invite-')));
  const file=name=>join(instance,name),folder=file('staging-products/demo-queue/resources');
  const identity=new IdentityStore(file('identity.sqlite'));
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const pem=publicKey.export({type:'spki',format:'pem'});
  identity.enroll({subjects:['developer','reviewer','viewer'],businesses:[],grants:[]});
  const login=name=>identity.redeem(identity.issue(name,name+':'+Buffer.alloc(32,5).toString('base64'))).token;
  const author=login('developer'),reviewer=login('reviewer'),viewer=login('viewer');
  const kit=buildKit(file('kit'));
  const spec={...scope,subject:'developer',reviewer:'reviewer',manifestSha256:proposal.manifest_sha256,
    maxSeries:2,maxDailyPoints:1800,installationId:'queue-metrics',kitKeySha256:kit.keySha256};
  const issue=(patch={},prepared=false)=>issueInvitation(instance,{...spec,...patch},proposal,privateKey,file('token'),kit.directory,prepared);
  const catalog=openCatalog({identity,origin,clock:()=>Date.now()},pem,instance);
  t.after(()=>{catalog.close();identity.close();rmSync(instance,{recursive:true,force:true});});
  const list=token=>catalog.decorate(token,identity.readBusinesses(token));
  const send=async(token,action='',body,mutate=()=>{},header={})=>{
    const batch=action==='/collector/v2/batches';
    const path=batch?action:action.startsWith('/')?'/monitor/api'+action:'/monitor/api/businesses/demo-queue/staging/developer'+(action?'/'+action:'');
    const input=typeof body==='string'?body:JSON.stringify(body);
    const req=Readable.from((async function*(){
      if(input){yield Buffer.from(input);await mutate();}
    })());
    const headers={host:'localhost:8844',...(batch?{authorization:'Bearer '+token}:{origin,'sec-fetch-site':'same-origin','x-mily-request':'monitor',
      'x-mily-session-ref':identity.describeSession(token).sessionRef,cookie:'__Host-mily_monitor='+token}),
      ...(body?{'content-type':'application/json','content-length':String(Buffer.byteLength(input))}:{}),...header};
    Object.assign(req,{url:path,method:input?'POST':'GET',headers,socket:{encrypted:true,servername:'localhost'},
      headersDistinct:Object.fromEntries(Object.entries(headers).map(([k,v])=>[k,[v]]))});
    const res={status:200,setHeader(k,v){this[k]=v;},writeHead(status){this.status=status;},
      end(data){this.result=JSON.parse(data);}};
    await catalog.handle(req,res,()=>{res.status=404;});
    return res;
  };
  return {instance,file,folder,identity,pem,privateKey,login,author,reviewer,viewer,issue,list,send,spec,kit};
}

test('management requires an independent scoped account and a current session and grant at commit',async t=>{
  const c=setup(t);
  registerProduct(c.instance,registration);
  c.issue({},true);
  const grant=(enabled,subject='viewer')=>managerAccess(c.instance,scope,subject,enabled);
  const rows=async(token=c.viewer)=>(await c.send(token,'/intake')).result.products;
  const path='/intake/demo-queue/staging/';
  const publish=(guard,mutate,header)=>c.send(c.viewer,path+'invite',{guard},mutate,header);
  assert.deepEqual(await rows(),[]);
  assert.throws(()=>grant(true,'reviewer'),/separate_manager_required/);
  assert.throws(()=>grant(true,'developer'),/separate_manager_required/);
  grant(true);
  assert.deepEqual(c.list(c.viewer),[]);
  assert.deepEqual(await rows(c.author),[]);
  assert.deepEqual(await rows(c.reviewer),[]);
  const [row]=await rows();
  assert.equal(row.invitation.state,'prepared');
  assert.ok(!JSON.stringify(row).includes(readFileSync(c.file('token'),'utf8')));
  assert.doesNotMatch(JSON.stringify(row),/collectorDigest|reviewKey|manifest_json|token_hash/);
  const {guard}=row;
  assert.equal((await publish(guard,undefined,{origin:'https://example.invalid'})).status,403);
  assert.equal((await publish(guard,undefined,{'x-mily-session-ref':'stale'})).status,403);
  assert.equal((await c.send(c.viewer,path+'invite',{guard,subject:'viewer'})).status,400);
  assert.equal((await c.send(c.viewer,'/intake/demo-queue/test/invite',{guard})).status,404);
  assert.equal((await c.send(c.viewer,'/intake/demo-queue/production/invite',{guard})).status,404);
  assert.equal((await publish(guard,()=>grant(false))).status,404);
  grant(true);
  assert.equal((await publish(guard)).status,409);
  const current=async()=>(await rows())[0].guard;
  assert.equal((await publish(await current())).status,200);
  assert.equal(c.list(c.author)[0].developer,true);
  const data={guard:await current(),reason:'security',kind:'host'};
  assert.equal((await c.send(c.reviewer,path+'pause',data)).status,404);
  assert.equal((await c.send(c.viewer,path+'pause',data)).status,200);
  assert.equal((await c.send(c.viewer,path+'resume',{...data,reason:'cleared'})).status,409);
  assert.equal((await c.send(c.viewer,path+'revoke-host',{guard:await current(),id:'other'})).status,404);
  assert.equal((await c.send(c.viewer,path+'withdraw',{guard:await current()})).status,200);
  assert.deepEqual(await rows(c.reviewer),[]);
  assert.equal((await c.send(c.author)).status,404);
  assert.deepEqual((await rows())[0].audit.map(e=>e.action),['withdraw','pause','invite','grant','revoke','grant','enroll','enroll']);
});

test('discarding a pending invitation prevents publication and does not revoke a product read',async t=>{
  const c=setup(t);
  registerProduct(c.instance,registration);
  c.issue({},true);
  managerAccess(c.instance,scope,'viewer',true);
  const [{guard}]=(await c.send(c.viewer,'/intake')).result.products;
  const act=action=>c.send(c.viewer,'/intake/demo-queue/staging/'+action,{guard});
  assert.equal((await act('withdraw')).status,200);
  assert.equal((await act('invite')).status,409);
  assert.equal(c.list(c.author)[0].developer,undefined);
  assert.equal(existsSync(join(c.folder,'withdrawn.json')),true);
  assert.equal(existsSync(join(c.folder,'invite.json')),false);
});

test('a pre-signed invitation cannot release after reviewer revocation or package tampering',async t=>{
  const c=setup(t);
  registerProduct(c.instance,registration);
  c.issue({},true);
  managerAccess(c.instance,scope,'viewer',true);
  const [{guard}]=(await c.send(c.viewer,'/intake')).result.products;
  const publish=()=>c.send(c.viewer,'/intake/demo-queue/staging/invite',{guard});
  const path=join(c.folder,'packages','verify.pem'),original=readFileSync(path);
  writeFileSync(path,'damaged');
  assert.equal((await publish()).status,503);
  writeFileSync(path,original);
  c.identity.revoke('reviewer',scope);
  assert.equal((await publish()).status,503);
  assert.equal(existsSync(join(c.folder,'invite.json')),false);
  assert.equal((await c.send(c.viewer,'/intake')).result.products[0].audit.length,3);
});

test('local preview verifies both grants, the policy, the pinned kit and catalog without creating credentials',t=>{
  const c=setup(t);
  const preview=patch=>previewInvitation(c.instance,{...c.spec,...patch},proposal,c.kit.directory);
  assert.throws(()=>preview({}),/reader_not_authorized/);
  registerProduct(c.instance,registration);
  for(const patch of [{maxDailyPoints:100001},{maxSeries:'2'},{kitKeySha256:'0'.repeat(64)},
    {reviewer:'viewer'},{manifestSha256:'0'.repeat(64)}])assert.throws(()=>preview(patch));
  assert.equal(preview({}).dailyPoints,1536);
  assert.equal(existsSync(c.folder),false);
  assert.equal(existsSync(c.file('token')),false);
  c.issue();
  assert.throws(()=>preview({}),/installation_exists/);
  const state=inspectProduct(c.instance,scope,c.pem);
  assert.equal(state.invitation.state,'invited');
  assert.equal(state.invitation.activeRevision,null);
  assert.ok(!JSON.stringify(state).includes(readFileSync(c.file('token'),'utf8')));
});

test('a platform hold blocks approval during upload, protects the pending decision and rejects an old guard after release',async t=>{
  const c=setup(t);
  registerProduct(c.instance,registration);
  c.issue();
  c.list(c.author);
  const input={guard:(await c.send(c.author)).result.guard,selected:['delivery_job']};
  const {hash}=(await c.send(c.author,'preview',input)).result.preview;
  assert.equal((await c.send(c.author,'submit',{...input,hash})).status,200);
  const decision={guard:(await c.send(c.reviewer)).result.guard,hash};
  const block=()=>changeIntake(c.instance,scope,'pause','business',0,'review');
  assert.equal((await c.send(c.reviewer,'approve',decision,block)).status,409);
  const held=(await c.send(c.reviewer)).result;
  assert.equal(held.pending.hash,hash);
  assert.equal(held.active,null);
  assert.equal((await c.send(c.reviewer,'approve',{hash,guard:held.guard})).status,409);
  changeIntake(c.instance,scope,'resume','business',1,'cleared');
  assert.equal((await c.send(c.reviewer,'approve',decision)).status,409);
  const guard=(await c.send(c.reviewer)).result.guard;
  assert.equal((await c.send(c.reviewer,'approve',{hash,guard})).status,200);
});

test('owner invitation pins both participants, environment, manifest, budget, issuer and package key before provisioning',t=>{
  const c=setup(t);
  assert.throws(()=>c.issue(),/reader_not_authorized/);
  assert.throws(()=>registerProduct(c.instance,{...registration,reviewer:'developer'}));
  assert.throws(()=>registerProduct(c.instance,{...registration,reviewer:'missing'}));
  assert.deepEqual(c.list(c.author),[]);
  registerProduct(c.instance,registration);
  for(const patch of [{environment:'production'},{environment:'test'},{reviewer:'developer'},{maxSeries:1},
    {subject:'viewer'},{manifestSha256:'0'.repeat(64)},{kitKeySha256:'a'.repeat(64)}]){
    assert.throws(()=>c.issue(patch));
    assert.equal(existsSync(c.file('token')),false);
    assert.equal(existsSync(c.folder),false);
  }
  c.issue();
  assert.throws(()=>c.issue(),/installation_exists/);
  const read=()=>readInvitation(c.folder,c.pem,'demo-queue','staging');
  assert.equal(read().current(),true);
  const file=join(c.folder,'invite.json'),record=JSON.parse(readFileSync(file));
  record.payload.spec.maxSeries=256;
  writeFileSync(file,JSON.stringify(record));
  assert.throws(read,/invalid_signature/);
  assert.equal(c.list(c.author)[0].developer,undefined);
});

test('developer endpoints reject cross-site, revoked and replayed writes, including loss of grant during body upload',async t=>{
  const c=setup(t);
  registerProduct(c.instance,registration);
  c.issue();
  const {author,reviewer,viewer,send}=c;
  assert.equal(c.list(author)[0].developer,true);
  const {result, ...res}=await send(author);
  assert.equal(res['Cache-Control'],'private, no-store');
  assert.equal(result.role,'publisher');
  assert.doesNotMatch(JSON.stringify(result),/untrusted|token_hash|credentialFile|reviewKey|<script>/);
  assert.equal((await send(viewer)).status,404);
  const input={guard:result.guard,selected:['delivery_job']};
  assert.equal((await send(author,'preview',input,undefined,{origin:'https://other.example'})).status,403);
  assert.equal((await send(author,'preview',input,undefined,{'x-mily-session-ref':'stale'})).status,403);
  assert.equal((await send(author,'preview','{"a":1,"a":2}')).status,400);
  assert.equal((await send(author,'preview',{...input,selected:['delivery_job','delivery_job']})).status,400);
  assert.equal((await send(reviewer,'preview',input)).status,403);
  const {preview}=(await send(author,'preview',input)).result;
  const body={...input,hash:preview.hash};
  const stale=await send(author,'submit',body,()=>c.identity.revoke('developer',scope));
  assert.ok([401,403,404,409].includes(stale.status));
  assert.equal((await send(reviewer)).result.pending,null);
});

test('staging approval is bound to the pending digest, pause blocks stale resumption and withdrawal invalidates access',async t=>{
  const c=setup(t);
  registerProduct(c.instance,registration);
  c.issue();
  const {author,reviewer,send}=c;
  c.list(author);
  const input={guard:(await send(author)).result.guard,selected:['delivery_job']};
  const {hash}=(await send(author,'preview',input)).result.preview;
  assert.equal((await send(author,'submit',{...input,hash})).status,200);
  assert.equal((await send(author,'submit',{...input,hash})).status,409);
  const decision={guard:(await send(reviewer)).result.guard,hash};
  assert.equal((await send(author,'approve',decision)).status,403);
  assert.equal((await send(reviewer,'approve',{...decision,hash:'1'.repeat(64)})).status,409);
  assert.equal((await send(reviewer,'approve',decision)).status,200);
  const state=(await send(author)).result;
  assert.equal(state.active.hash,hash);
  assert.equal((await send(author,'pause',{guard:state.guard})).status,200);
  assert.equal((await send(author,'resume',{guard:state.guard})).status,409);
  assert.equal((await send(reviewer)).result.paused,true);
  withdraw(c.instance,'demo-queue','staging',c.pem);
  assert.equal((await send(author,'access')).status,404);
  assert.equal((await send(reviewer,'files/verify.pem')).status,404);
  assert.equal(c.list(author)[0].developer,undefined);
});

function renewal(t){
  const c=setup(t);
  registerProduct(c.instance,registration);
  const first=c.issue();
  managerAccess(c.instance,scope,'viewer',true);
  c.list(c.author);
  const status=async()=>(await c.send(c.viewer,'/intake')).result.products[0];
  const stage=(n,file)=>prepareRenewal(c.instance,scope,n,c.privateKey,file&&c.file(file));
  const act=(guard,action='renew',token=c.viewer,mutate)=>c.send(token,'/intake/demo-queue/staging/'+action,{guard},mutate);
  return {...c,first,status,stage,act};
}

test('invitation preflight, issue and extension must fit entirely within the kit lifetime',t=>{
  const c=setup(t);
  registerProduct(c.instance,registration);
  const day=86400000;
  let now=c.kit.expiresAt-day+1;
  t.mock.method(Date,'now',()=>now);
  assert.throws(()=>previewInvitation(c.instance,c.spec,proposal,c.kit.directory),/kit_expires_first/);
  assert.throws(()=>c.issue(),/kit_expires_first/);
  assert.equal(existsSync(c.file('token')),false);
  assert.equal(existsSync(c.folder),false);
  now=c.kit.expiresAt-day-60000;
  c.issue();
  assert.throws(()=>prepareRenewal(c.instance,scope,1,c.privateKey,c.file('next')),/kit_expires_first/);
  assert.equal(existsSync(c.file('next')),false);
});

test('a shorter role lifetime blocks pre-signing and is rechecked before activating a rotation',async t=>{
  const c=renewal(t);
  const db=new DatabaseSync(join(c.folder,'platform.sqlite'));
  try{
    const original=db.prepare("SELECT expires FROM e033_authorizations WHERE role='reviewer'").get().expires;
    const set=expires=>db.prepare("UPDATE e033_authorizations SET expires=? WHERE role='reviewer'").run(expires);
    set(c.first.expiresAt+1000);
    assert.throws(()=>c.stage(1,'next'),/grant_unavailable/);
    assert.equal(existsSync(c.file('next')),false);
    set(original);
    const next=c.stage(1,'next');
    const draft=await c.status();
    set(next.expiresAt-1);
    assert.equal((await c.act(draft.guard)).status,409);
    assert.equal((await c.status()).invitation.keyGeneration,1);
    assert.equal((await c.status()).invitation.renewal.id,next.id);
    assert.deepEqual((await c.status()).audit,draft.audit);
  }finally{db.close();}
});

test('renewal is scoped and replay safe, preserves a platform hold and extends only the signed lifetime',async t=>{
  const c=renewal(t);
  const original=await c.status();
  const initial=(await c.send(c.author)).result;
  assert.throws(()=>c.stage(0),/stale_renewal/);
  const prepared=c.stage(1);
  assert.equal(prepared.active,false);
  assert.equal(prepared.rotate,false);
  assert.equal(prepared.expiresAt,c.first.expiresAt+86400000);
  assert.throws(()=>c.stage(1),/stale_renewal/);
  assert.equal((await c.act(original.guard)).status,409);
  let draft=await c.status();
  assert.equal(draft.invitation.expiresAt,c.first.expiresAt);
  assert.equal((await c.act(draft.guard,'renew',c.reviewer)).status,404);
  assert.equal((await c.act(draft.guard,'renew',c.author)).status,404);
  assert.equal((await c.act(draft.guard,'cancel-renewal')).status,200);
  const replacement=c.stage(1);
  assert.notEqual(replacement.id,prepared.id);
  assert.equal((await c.act(draft.guard)).status,409);
  changeIntake(c.instance,scope,'pause','all',0,'review');
  draft=await c.status();
  assert.equal((await c.act(draft.guard)).status,200);
  assert.equal((await c.act(draft.guard)).status,409);
  assert.equal((await c.status()).businessPaused,true);
  assert.equal((await c.status()).invitation.keyGeneration,1);
  assert.equal((await c.send(c.author,'preview',{guard:initial.guard,selected:['delivery_job']})).status,409);
  const after=(await c.send(c.author)).result;
  assert.equal(after.guard.generation,2);
  assert.equal(after.expiresAt,prepared.expiresAt);
  const read=()=>readInvitation(c.folder,c.pem,'demo-queue','staging');
  let now=c.first.expiresAt;
  t.mock.method(Date,'now',()=>now);
  assert.equal(read().current(),true);
  assert.equal(c.list(c.login('developer'))[0].developer,true);
  now=prepared.expiresAt;
  assert.equal(read().current(),false);
  assert.equal(c.list(c.login('developer'))[0].developer,undefined);
  assert.throws(()=>c.stage(2),/invitation_inactive/);
});

test('renewal requires the original signer, valid readers and the surviving invitation at decision time',async t=>{
  const c=renewal(t);
  const other=generateKeyPairSync('ed25519').privateKey;
  assert.throws(()=>prepareRenewal(c.instance,scope,1,other),/invalid_signature/);
  const next=c.stage(1,'rotated');
  const row=await c.status();
  assert.equal(row.invitation.renewal.rotate,true);
  assert.equal(row.invitation.renewal.id,next.id);
  assert.equal(JSON.stringify(row).includes(readFileSync(c.file('rotated'),'utf8')),false);
  assert.equal((await c.act(row.guard,'renew',c.viewer,()=>c.identity.revoke('reviewer',scope))).status,409);
  assert.equal((await c.status()).invitation.generation,1);
  assert.equal((await c.act(row.guard,'withdraw')).status,200);
  assert.equal((await c.act(row.guard)).status,409);
  assert.throws(()=>c.stage(1));
});

test('failed grant switch rolls back the signed term, credential and audit together',async t=>{
  const c=renewal(t);
  c.stage(1,'next');
  const row=await c.status();
  const db=new DatabaseSync(join(c.folder,'platform.sqlite'));
  try{
    const key=()=>db.prepare("SELECT token_hash FROM e033_roles WHERE role='collector'").get().token_hash;
    const original=key();
    db.exec("CREATE TRIGGER fail BEFORE UPDATE ON invite_renewals BEGIN SELECT RAISE(ABORT,'fail'); END");
    assert.equal((await c.act(row.guard)).status,503);
    assert.equal(key(),original);
    assert.deepEqual((await c.status()).audit,row.audit);
    db.exec('DROP TRIGGER fail');
    assert.equal((await c.act(row.guard)).status,200);
    assert.notEqual(key(),original);
    assert.equal((await c.status()).invitation.keyGeneration,2);
    db.exec("UPDATE invite_renewals SET signature='invalid'");
    assert.throws(()=>readInvitation(c.folder,c.pem,'demo-queue','staging'),/invalid_renewal/);
    assert.equal((await c.status()).invitation.state,'unknown');
    assert.equal(withdraw(c.instance,'demo-queue','staging',c.pem).withdrawn,true);
    assert.equal((await c.status()).invitation.state,'withdrawn');
  }finally{db.close();}
});

test('accelerated 1,440 minute slots cross UTC and the original deadline, fencing a rotation during upload',async t=>{
  const day=86400000,minute=60000;
  let now=Math.floor(Date.now()/day)*day+22*3600000;
  t.mock.method(Date,'now',()=>now);
  const c=renewal(t);
  const input={guard:(await c.send(c.author)).result.guard,selected:['delivery_job','delivery_ratio']};
  const {hash}=(await c.send(c.author,'preview',input)).result.preview;
  assert.equal((await c.send(c.author,'submit',{...input,hash})).status,200);
  const {guard}=(await c.send(c.reviewer)).result;
  assert.equal((await c.send(c.reviewer,'approve',{guard,hash})).status,200);
  const plan=(await c.send(c.author)).result.active.plan;
  const post=(key,body,during)=>c.send(key,'/collector/v2/batches',body,during);
  const original=readFileSync(c.file('token'),'utf8');
  let key=original,totals=[0,0],last;
  const start=now+30*minute;
  const view=async()=>(await c.send(c.login('developer'))).result;
  for(let n=0;n<1440;n++){
    now=start+n*minute;
    const task={...proposal.samples[0],observed_at:now,last_heartbeat_at:now};
    const events=[{definition_id:'delivery_job',definition_version:'1.0.0',resource_key:'delivery-job',sample:task}];
    if(n%15===0)events.push({definition_id:'delivery_ratio',definition_version:'1.0.0',resource_key:'delivery-job',
      sample:{...proposal.samples[1],observed_at:now,window_start:now-900000,window_end:now}});
    const body={schema_version:2,plan_revision:plan,stream_id:'5'.repeat(32),sequence:n+1,events};
    if(n===90){
      assert.equal((await post(key,last)).result.status,'duplicate');
      assert.equal((await view()).utcPoints.used,0);
    }
    if(n===1380){
      c.stage(1,'next');
      const manager=c.login('viewer');
      const draft=(await c.send(manager,'/intake')).result.products[0];
      const rotate=async()=>assert.equal((await c.act(draft.guard,'renew',manager)).status,200);
      assert.equal((await post(key,body,rotate)).status,401);
      key=readFileSync(c.file('next'),'utf8');
      assert.equal((await post(key,last)).result.status,'duplicate');
      assert.equal((await view()).utcPoints.used,totals[1]);
    }
    const result=await post(key,body);
    assert.equal(result.result.status,'stored','minute '+n+' status '+result.status);
    totals[Number(n>=90)]+=events.length;
    last=body;
  }
  assert.deepEqual(totals,[96,1440]);
  assert.ok(now>c.first.expiresAt);
  const latest=await view();
  assert.equal(latest.lastStoredAt,now);
  assert.equal(latest.utcPoints.used,1440);
  assert.equal(latest.active.plan,plan);
  assert.equal((await post(original,last)).status,401);
  assert.equal((await post(key,last)).result.status,'duplicate');
  now=latest.expiresAt;
  assert.equal((await post(key,last)).status,403);
});

test('invitation expires at the signed boundary even when the service remains open',t=>{
  const c=setup(t);
  registerProduct(c.instance,registration);
  const expiry=c.issue().expiresAt;
  const invite=readInvitation(c.folder,c.pem,'demo-queue','staging');
  assert.equal(invite.current(),true);
  t.mock.method(Date,'now',()=>expiry);
  assert.equal(invite.current(),false);
});
