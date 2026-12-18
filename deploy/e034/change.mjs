// Operator-mediated test plan changes. Preview is read only. Only a stopped,
// isolated copy can be swapped into service by the existing release worker.
import {DatabaseSync} from 'node:sqlite';
import {verify} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {join} from 'node:path';
import {lstatSync,writeFileSync,unlinkSync} from 'node:fs';
import {exact} from '../../p0/collector/application-protocol.mjs';
import {openActivation,verifyApproval} from '../../p0/platform/activation.mjs';
import {readPrivate} from '../../p0/platform/private-file.mjs';
import {PlatformRegistry,schemaDigest} from '../../p0/platform/registry.mjs';
import {Grants} from '../../p0/platform/grants.mjs';
import {MetricStore} from '../../p0/platform/ingest.mjs';
import {compare} from '../../tools/monitoring-kit/review.mjs';
import {check,decisionBytes,hash,validateDraft} from '../../tools/monitoring-kit/plan.mjs';
import {claim,policy,scope} from './policy.mjs';

const id=scope.installationId;
const roles=['collector','reader'];
function generation(db,role) {
  const row=db.prepare('SELECT generation,action,issued,expires,resources FROM e033_authorizations WHERE installation=? AND role=? ORDER BY generation DESC LIMIT 1').get(id,role);
  check(row,'missing_generation');
  return row;
}
function assertHistory(db,active,next) {
  const rows=db.prepare('SELECT candidate,revision,sha,state FROM e033_changes WHERE installation=? ORDER BY rowid DESC').all(id);
  check(rows.length<48,'change_capacity');
  check(!rows.some(r=>r.state==='pending'||r.sha===next.sha256||r.revision===next.manifest.revision),'revision_conflict');
  const pending=new Set(next.manifest.definitions.map(d=>d.id));
  for(const row of rows) {
    if(row.state!=='superseded'&&row.sha!==active.sha)continue;
    const old=JSON.parse(row.candidate);
    old.manifest.definitions=old.manifest.definitions.filter(d=>pending.has(d.id));
    if(!old.manifest.definitions.length)continue;
    compare(old,next);
    for(const d of old.manifest.definitions)pending.delete(d.id);
    if(!pending.size)break;
  }
}

function inspect(db,folder,pem,q,now) {
  const {next,plan,resources,approvedSources,renew}=validateDraft(q,now);
  const stored=db.prepare('SELECT * FROM e033_scopes').all();
  check(stored.length===1&&stored[0].business===scope.businessId&&stored[0].environment==='test'&&
    stored[0].installation===id,'scope_denied');
  const priorPolicy=JSON.parse(stored[0].policy);
  check(equal({...priorPolicy,sources:policy.sources},policy),'policy_mismatch');
  const active=db.prepare("SELECT * FROM e033_changes WHERE installation=? AND state='active'").get(id);
  check(active&&active.plan===q.base_plan_revision&&active.sha===(renew?next.sha256:next.baseSha256),'base_conflict');
  const previous=JSON.parse(active.candidate);
  for(const item of db.prepare('SELECT changes FROM e033_changes WHERE installation=?').iterate(id)){
    const log=JSON.parse(item.changes);
    check(![log.audit,log.lastRenewal].some(e=>e?.requestId===q.id),'request_already_decided');
  }
  check(previous.report.sha256===active.sha&&previous.manifest.revision===active.revision,'invalid_baseline');
  if(renew)check(equal(previous.manifest,next.manifest),'wrong_renewal');
  else assertHistory(db,active,next);
  const diff=compare(previous,next);
  const credentials=db.prepare('SELECT role,token_hash FROM e033_roles WHERE installation=? ORDER BY role').all(id);
  const grants=Object.fromEntries(roles.map(role=>[role,generation(db,role)]));
  const file=join(folder,'activation.json');
  const enabled=Boolean(lstatSync(file,{throwIfNoEntry:false}));
  let approval=null;
  if(enabled) {
    approval=verifyApproval(readPrivate(file),pem);
    const names=[...new Set(priorPolicy.sources.map(s=>s.resource))].sort();
    check(approval.installationId===id&&approval.businessId===scope.businessId&&approval.subject==='operator'&&
      approval.planRevision===active.plan&&approval.manifestSha256===active.sha&&equal(names,approval.resources)&&
      approval.issuedAt<=now&&credentials.length===2,'invalid_baseline');
    for(const [i,role] of roles.entries()) {
      const g=grants[role];
      check(credentials[i].role===role&&credentials[i].token_hash===approval[role+'Digest']&&
        g.action!=='revoke'&&g.issued<=now&&equal(JSON.parse(g.resources),names),'grant_mismatch');
      check(renew||now<Math.min(g.expires,approval.expiresAt),'renew_before_change');
    }
  } else check(renew&&credentials.length===0&&roles.every(role=>grants[role].action==='revoke'),'renew_before_change');
  const target={...policy,sources:approvedSources};
  const reviewId=hash(['mily.review.test.v1',hash(q),active.plan,active.sha,grants,approval,target]);
  const {revision,dailyPoints,series}=next.report;
  const usage=db.prepare('SELECT utc_day,points FROM e033_usage WHERE installation=?').get(id);
  const day=Math.floor(now/86400000);
  check(!usage||usage.utc_day<=day,'clock_regression');
  const used=usage?.utc_day===day?usage.points:0;
  const review={action:renew?'renew':'change',...scope,basePlan:active.plan,baseSha256:active.sha,
    revision,manifestSha256:next.sha256,planRevision:plan,requestId:q.id,requestDigest:hash(q),reviewId,
    expiresAt:q.created_ms+86400000,resources,definitions:next.manifest.definitions,owner:next.manifest.owner,
    conditions:next.manifest.resources,diff,series,dailyPoints,remainingPoints:policy.maxDailyPoints-dailyPoints,
    todayUsed:used,todayRemaining:policy.maxDailyPoints-used,rotateBothKeys:true,requiresBriefStop:true,activated:false};
  return {review,previous,active,grants,enabled,target,next,renew};
}

function commit(db,q,envelope,pem,context,now,validateOnly) {
  const {review:r,previous,active,grants,enabled,target,next,renew}=context;
  check(exact(envelope,['request','reviewId','grant','proof'])&&r.reviewId===envelope.reviewId,'stale_review');
  const raw=envelope.grant,a=verifyApproval(raw,pem);
  const expected={...claim(a.issuedAt,raw.reader,a.collectorDigest),resources:r.resources,
    manifestSha256:r.manifestSha256,planRevision:r.planRevision};
  check(equal(a,expected)&&a.issuedAt<=now&&now-a.issuedAt<900000&&
    roles.every(role=>a.issuedAt>grants[role].issued),'invalid_grant');
  const sig=Buffer.from(envelope.proof,'base64');
  check(sig.length===64&&sig.toString('base64')===envelope.proof&&
    verify(null,decisionBytes(q,r.reviewId,a),pem,sig),'bad_signature');
  const priorKeys=db.prepare('SELECT token_hash FROM e033_roles').all();
  check(priorKeys.every(row=>![a.readerDigest,a.collectorDigest].includes(row.token_hash)),'key_reuse');
  if(validateOnly)return;
  const audit={reviewId:r.reviewId,requestId:q.id,requestDigest:r.requestDigest,approvedAt:a.issuedAt,
    basePlan:active.plan,proof:envelope.proof,approvalDigest:hash(a)};
  if(!renew) {
    check(db.prepare("UPDATE e033_changes SET state='superseded' WHERE installation=? AND state='active' AND plan=?")
      .run(id,active.plan).changes===1,'base_conflict');
    const candidate=JSON.stringify({manifest:next.manifest,report:{revision:r.revision,sha256:next.sha256,
      series:r.series,dailyPoints:r.dailyPoints}});
    db.prepare(`INSERT INTO e033_changes(installation,sha,revision,base,plan,candidate,changes,state,requested,decided)
      VALUES(?,?,?,?,?,?,?,'active',?,?)`).run(id,next.sha256,r.revision,active.sha,r.planRevision,
        candidate,JSON.stringify({...r.diff,audit}),q.created_ms,now);
    const binding=(planRevision,manifest)=>({...scope,ttlMs:policy.ttlMs,planRevision,manifest});
    new MetricStore(db).carry(binding(active.plan,previous.manifest),binding(r.planRevision,next.manifest));
  } else {
    const changes=JSON.parse(active.changes);
    changes.lastRenewal=audit;
    db.prepare('UPDATE e033_changes SET changes=? WHERE installation=? AND plan=?').run(JSON.stringify(changes),id,active.plan);
  }
  db.prepare('UPDATE e033_scopes SET policy=? WHERE installation=?').run(JSON.stringify(target),id);
  const manager=new Grants(db,()=>now);
  for(const role of roles)manager.issue(target,role,{generation:grants[role].generation,
    resources:a.resources,ttlMs:a.expiresAt-now},enabled?'rotate':'grant',a[role+'Digest']);
  return raw;
}

export function processPlan(folder,pem,input,action,now=Date.now()) {
  check(['review-test','validate-change','approve-test'].includes(action),'invalid_operation');
  const write=action==='approve-test',q=action==='review-test'?input:input.request;
  const file=join(folder,'platform.sqlite');
  check(lstatSync(file).isFile(),'missing_registry');
  const db=new DatabaseSync(file,{readOnly:!write});
  let raw,review;
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=400; PRAGMA foreign_keys=ON;');
    if(write)db.exec('PRAGMA synchronous=FULL; PRAGMA max_page_count=16384; BEGIN IMMEDIATE');
    else db.exec('BEGIN');
    check(schemaDigest(db)===PlatformRegistry.schemaDigest()&&(!write||
      (db.prepare('PRAGMA quick_check').get().quick_check==='ok'&&!db.prepare('PRAGMA foreign_key_check').get())),'invalid_registry');
    const context=inspect(db,folder,pem,q,now);
    review=context.review;
    if(action==='review-test')return review;
    raw=commit(db,q,input,pem,context,now,!write);
    if(!write)return {ok:true};
    db.exec('COMMIT');
  } finally {
    if(db.isTransaction)db.exec('ROLLBACK');
    db.close();
  }
  // This directory is still private staging. Only a verified pair is eligible for exchange.
  const activation=join(folder,'activation.json');
  if(lstatSync(activation,{throwIfNoEntry:false}))unlinkSync(activation);
  writeFileSync(activation,JSON.stringify(raw),{flag:'wx',mode:0o600,flush:true});
  const verified=openActivation(folder,pem);
  const registry=new PlatformRegistry(file);
  try {registry.resourceScope(raw.reader,verified.approval);}finally{registry.close();}
  return {test:'approved',planRevision:review.planRevision,manifestSha256:review.manifestSha256};
}
