// Shared contract for TEST only. Input is data and never includes a filename to open on B.
import {createHash,randomBytes} from 'node:crypto';
import {exact} from '../../p0/collector/application-protocol.mjs';
import {createProposal,validateProposal} from './exchange.mjs';

export const MAX_REQUEST=128*1024;
export const scope={project_key:'vite-ai',environment:'test',installation_id:'vite-ai-test-e034'};
export const sources=[
  ['approval-notice','approval_delivery','approval_summary','task.v1',60],
  ['approval-notice','notice_send','notification_windows','ratio.v1',900],
  ['wechat-execution','wechat_execution','wechat_execution_summary','task.v1',300],
  ['moment-execution','moment_execution','moment_execution_summary','task.v1',600]
];
export const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const isDigest=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
export function check(ok,reason){if(!ok)throw Error(reason);}

export function prepare(basePlan,previous,target) {
  const proposal=createProposal('test',previous??'-',target);
  const draft={protocol:previous?'mily.plan-change.draft.v1':'mily.plan-renew.draft.v1',
    ...scope,base_plan_revision:basePlan,id:randomBytes(16).toString('hex'),created_ms:Date.now(),proposal};
  validateDraft(draft);
  return draft;
}

export function validateDraft(q,now=Date.now()) {
  check(exact(q,['protocol',...Object.keys(scope),'base_plan_revision','id','created_ms','proposal'])&&
    Object.entries(scope).every(([k,v])=>q[k]===v)&&isDigest(q.base_plan_revision),'scope_mismatch');
  const renew=q.protocol==='mily.plan-renew.draft.v1';
  check(renew||q.protocol==='mily.plan-change.draft.v1','invalid_protocol');
  check(typeof q.id==='string'&&/^[0-9a-f]{32}$/.test(q.id)&&Number.isSafeInteger(q.created_ms)&&
    q.created_ms<=now+5000&&now-q.created_ms<86400000,'request_expired');
  check(Buffer.byteLength(JSON.stringify(q))+1<=MAX_REQUEST,'request_too_large');
  const next=validateProposal(q.proposal),m=next.manifest;
  check(next.environment==='test'&&m.project_key===scope.project_key&&
    (next.baseSha256===null)===renew,'scope_mismatch');
  const resources=m.resources.map(r=>r.key).sort();
  check(resources.every(r=>m.definitions.some(d=>d.resource===r)),'unused_resource');
  const approvedSources=m.definitions.map(d=>{
    const match=sources.find(([r,id,alias,t])=>d.resource===r&&d.id===id&&d.source_alias===alias&&d.template===t);
    check(match,'source_not_approved');
    check(d.interval_seconds>=match[4],'source_too_frequent');
    return {resource:d.resource,alias:d.source_alias,template:d.template,minimumSeconds:match[4]};
  });
  check(next.report.series<=8&&next.report.dailyPoints<=2000,'quota_exceeded');
  const plan=renew?q.base_plan_revision:hash(['mily.plan.test.v1',scope,q.id,q.base_plan_revision,next.sha256]);
  return {next,resources,approvedSources,plan,renew};
}

// Bind the signed decision to the request, the server's grant snapshot and the exact new activation.
export function decisionBytes(request,reviewId,approval) {
  check(isDigest(reviewId),'invalid_review_id');
  return Buffer.from(JSON.stringify(['mily.test.approve.v1',hash(request),reviewId,hash(approval)]));
}
