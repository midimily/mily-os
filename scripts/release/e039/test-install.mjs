// Local lab only. Every run creates its own signing key and test installation.
// The operator's signing directory and all existing authorizations are off limits.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {generateKeyPairSync} from 'node:crypto';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {root} from '../../lib/foundation.mjs';
import {stage,permit} from '../../../deploy/e034/provision.mjs';
import {processPlan} from '../../../deploy/e034/change.mjs';
import {digest} from '../../../p0/platform/activation.mjs';
import {createProposal,matchReceipt} from '../../../tools/monitoring-kit/exchange.mjs';
import {prepare} from '../../../tools/monitoring-kit/plan.mjs';
import {reviewedTestManifest} from '../../../tools/monitoring-kit/pilot-policy.mjs';

const baseline=join(root,'docs/integration/examples/vite-ai.manifest.json');

export function installTest(dir) {
  const home=mkdtempSync(join(dir,'test-signer-')),store=join(dir,'resources');
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const pem=publicKey.export({type:'spki',format:'pem'});
  writeFileSync(join(home,'owner.pem'),privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600,flag:'wx'});
  function issue(request,reviewId) {
    const dest=mkdtempSync(join(home,'test-'));
    const args=[join(root,'scripts/release/e034/issue.mjs'),home,dest,digest(pem)];
    if(request){
      const draft=join(dest,'draft.json');
      writeFileSync(draft,JSON.stringify(request),{mode:0o600,flag:'wx'});
      args.push(draft,reviewId);
    }
    const bytes=execFileSync(process.execPath,args,{cwd:home,env:{PATH:process.env.PATH},timeout:10000});
    return {bytes,token:readFileSync(join(dest,'collector-token'),'utf8')};
  }
  mkdirSync(store,{mode:0o700});
  const first=issue();
  const initial=createProposal('test','-',baseline);
  const installed=stage(store,permit(first.bytes,pem),pem,initial,'authorize-test');
  assert.equal(installed.test,'approved');

  function change(active,manifest,renew=false,peerDraft=null){
    const prior=renew?createProposal('test',baseline,manifest):initial;
    assert.equal(matchReceipt(prior,active).state,'active');
    const draft=peerDraft??prepare(active.plan_revision,renew?null:baseline,manifest);
    assert.equal(draft.proposal.manifest_sha256,reviewedTestManifest);
    const review=processPlan(store,pem,draft,'review-test');
    assert.equal(review.activated,false);
    assert.equal(review.series,4);
    assert.equal(review.dailyPoints,1968);
    assert.equal(review.remainingPoints,32);
    assert.equal(review.action,renew?'renew':'change');
    assert.equal(review.planRevision===active.plan_revision,renew);
    const next=issue(draft,review.reviewId),signed=JSON.parse(next.bytes);
    assert.deepEqual(processPlan(store,pem,signed,'validate-change'),{ok:true});
    const copy=mkdtempSync(join(dir,'test-staging-'));
    for(const f of ['activation.json','platform.sqlite'])copyFileSync(join(store,f),join(copy,f));
    const approved=processPlan(copy,pem,signed,'approve-test');
    assert.equal(approved.planRevision,review.planRevision);
    assert.throws(()=>processPlan(copy,pem,signed,'validate-change'),/base_conflict|request_already_decided/);
    const old=join(home,review.reviewId);
    renameSync(store,old);
    try{renameSync(copy,store);}catch(e){renameSync(old,store);throw e;}
    return {testPlan:review.planRevision,testToken:next.token,testRevision:review.revision,
      todayUsed:review.todayUsed,proposal:renew?prior:draft.proposal,...(peerDraft?{review}:{})};
  }
  return {testKey:pem,testRevision:'1.1.0',testPlan:installed.planRevision,testToken:first.token,change};
}
