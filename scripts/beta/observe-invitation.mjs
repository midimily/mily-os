// Disposable test accounts only. Use the same role-scoped HTTPS actions as the
// console. Keep the owner key out of the platform and offline during sampling.
import {resolve} from 'node:path';
import {unlinkSync} from 'node:fs';

const scope=['demo-queue','test'],list='/monitor/api/businesses',intake='/monitor/api/intake';
const developer=list+'/demo-queue/test/developer';
const active='/v2/plans/active';
function check(ok){if(!ok)throw Error('invitation_check_failed');}

export function invitationFlow({identity,api,login,authorize,operator,run,read,load,save,sha,phase}){
  const manager=async()=>{
    const ref=await login('manager');
    const view=async()=>{
      const {products}=await api(intake,200,null,{ref});
      check(products.length===1&&products[0].role==='manager'&&products[0].businessId===scope[0]&&
        products[0].environment===scope[1]);
      return products[0];
    };
    const change=async(action,guard,details={},status=200)=>
      api(intake+'/demo-queue/test/'+action,status,{guard,...details},{ref});
    return {view,change};
  };
  const plan=(key,status=200)=>api(active,status,null,{bearer:read(key)});
  let original,next,revision;
  function prepare(){
    phase('preflight');
    check(sha('scripts/beta/operator.mjs')===identity.operator&&sha('observe-invitation.mjs')===identity.workflow&&
      sha('candidate/release/release.json')===identity.kitRelease&&
      sha('tools/beta-kit/verify.mjs')===load('release/release.json').sourceHashes['tools/beta-kit/verify.mjs']);
    const policy=resolve('policy.json'),manifest=resolve('product/manifest.json'),kit=resolve('candidate');
    const preview=operator('preview',policy,manifest,kit);
    check(!preview.invited&&preview.dailyPoints===1536&&preview.manifestSha256===identity.manifest);
    operator('console-grant',...scope,'manager');
    original=operator('prepare',policy,manifest,resolve('keys/owner.pem'),resolve('business-key'),kit);
    check(!original.invited);
  }
  async function issue(){
    phase('issue');
    const mgr=await manager();
    const pending=await mgr.view();
    check(pending.invitation.state==='prepared'&&(await api(list)).businesses.length===0);
    await mgr.change('invite',pending.guard);
    const signed=await mgr.view();
    check(signed.invitation.state==='invited'&&signed.invitation.expiresAt===original.expiresAt&&
      signed.audit[0].actor==='manager'&&signed.audit[0].action==='invite');
    const ref=await authorize();
    phase('discover');
    const listing=await api(list);
    check(listing.businesses.length===1&&listing.businesses[0].developer===true);
    phase('proposal');
    const first=await api(developer);
    check(first.role==='publisher'&&!first.active&&first.kit.version===identity.kit&&first.guard.generation===1);
    phase('before_approval');
    await plan('business-key',403);
    phase('preview');
    const input={guard:first.guard,selected:['delivery_job','delivery_ratio']};
    const {preview}=await api(developer+'/preview',200,input,{ref});
    check(preview.hash===identity.manifest&&preview.report.dailyPoints===1536);
    phase('submit');
    await api(developer+'/submit',200,{...input,hash:preview.hash},{ref});
    phase('review');
    const reviewer=await login('reviewer');
    const {products}=await api(intake,200,null,{ref:reviewer});
    const row=products[0];
    check(products.length===1&&row.role==='reviewer'&&row.review.pending.hash===preview.hash);
    await api(developer+'/approve',200,{guard:row.review.guard,hash:preview.hash},{ref:reviewer});
    const approved=await api(developer);
    revision=approved.active.plan;
    check(approved.active.hash===identity.manifest&&approved.active.selected.length===2&&
      (await plan('business-key')).plan_revision===revision);
    phase('presign');
    next=operator('prepare-renewal',...scope,'1',resolve('keys/owner.pem'),resolve('replacement'));
    check(next.rotate&&!next.active&&next.generation===2&&next.expiresAt===original.expiresAt+86400000);
    unlinkSync('keys/owner.pem');
    await plan('replacement',401);
    return {...original,planRevision:revision};
  }
  async function rotate(streams,index){
    phase('rotate');
    const mgr=await manager(),row=await mgr.view();
    check(row.invitation.renewal.id===next.id&&row.invitation.generation===1&&row.invitation.keyGeneration===1);
    await plan('replacement',401);
    check((await plan('business-key')).plan_revision===revision);
    await mgr.change('renew',row.guard);
    const at=Date.now();
    await mgr.change('renew',row.guard,{},409);
    await plan('business-key',401);
    check((await plan('replacement')).plan_revision===revision);
    const {invitation:i,audit}=await mgr.view();
    check(i.generation===2&&i.keyGeneration===2&&i.expiresAt===next.expiresAt&&!i.renewal&&
      audit[0].action==='renew'&&audit[0].rotate&&audit[0].actor==='manager');
    phase('renew_senders');
    for(const kind of ['host','business']){
      const config=load(kind+'.json');
      config.expires_at=next.expiresAt;
      if(kind==='business'){
        config.credentialFile=resolve('replacement');
        config.collector_sha256=sha('replacement');
      }
      const path=resolve(kind+'-renewed.json');
      save(path,config);
      const state=run('operator/manage.mjs','renew',path,resolve(kind));
      check(state.enabled&&!state.pending&&state.stream===streams[kind]&&state.nextSequence===index+1&&
        state.lastReceipt.sequence===index&&state.expires_at===next.expiresAt);
    }
    await authorize();
    const updated=await api(developer);
    check(updated.active.plan===revision&&updated.guard.generation===2&&updated.expiresAt===next.expiresAt);
    return {at,expires:i.expiresAt,generation:i.generation,keyGeneration:i.keyGeneration,
      plan:updated.active.plan,oldDenied:true,pendingDenied:true,replayDenied:true,audited:true};
  }
  async function retire(){
    phase('exit_checks');
    await plan('business-key',401);
    check((await plan('replacement')).plan_revision===revision);
    const mgr=await manager(),before=await mgr.view();
    check(before.invitation.generation===2&&before.hosts.length===1&&before.hosts[0].enabled);
    await mgr.change('withdraw',before.guard);
    await plan('replacement',403);
    const after=await mgr.view();
    check(after.invitation.state==='withdrawn'&&after.hosts[0].enabled);
    await mgr.change('revoke-host',after.guard,{id:after.hosts[0].id});
    await api('/collector/v1/host',401,load('product/host.sample.json'),{bearer:read('host-key')});
    const end=await mgr.view();
    check(!end.hosts[0].enabled&&end.audit[0].action==='revoke-host'&&end.audit[1].action==='withdraw');
    return {businessDenied:true,hostDenied:true,audited:true};
  }
  return {prepare,issue,rotate,retire};
}
