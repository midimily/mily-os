// Only subsets of an operator-signed catalog are selectable. The server owns
// the predecessor, revision, samples, quota calculation and reviewer identity.
import {isDeepStrictEqual as same} from 'node:util';
import {exact} from '../collector/application-protocol.mjs';
import {demand} from '../identity/policy.mjs';
import {digest} from '../platform/activation.mjs';
import {validateProposal} from '../../tools/monitoring-kit/exchange.mjs';
import {compare} from '../../tools/monitoring-kit/review.mjs';

const ids=manifest=>manifest.definitions.map(d=>d.id);
export const encodeManifest=m=>JSON.stringify(m,null,2)+'\n';
export function workflow({db,registry,payload,manifest,current,term}){
  const {spec,publisher,reviewKey,proposal}=payload;
  const {businessId,environment,installationId,maxDailyPoints,maxSeries}=spec;
  const scope={businessId,environment,installationId};
  const approval={...scope,audience:'mily-os/resource-'+environment+'/v1',
    get expiresAt(){return term.expiresAt;},get collectorDigest(){return term.collectorDigest;},
    resources:manifest.resources.map(r=>r.key).sort()};
  const control=()=>db.prepare('SELECT paused,epoch,changed FROM invite_control WHERE id=1').get();
  const allowed=ids(manifest);
  function subset(selected,revision){
    demand(Array.isArray(selected)&&selected.length>0&&selected.length<=allowed.length&&
      new Set(selected).size===selected.length&&selected.every(key=>allowed.includes(key)),400,'invalid_selection');
    const definitions=manifest.definitions.filter(d=>selected.includes(d.id));
    const resources=manifest.resources.filter(r=>definitions.some(d=>d.resource===r.key));
    return {...manifest,revision,definitions,resources};
  }
  function load(state){
    const row=db.prepare('SELECT * FROM e033_changes WHERE installation=? AND state=? ORDER BY rowid DESC LIMIT 1')
      .get(installationId,state);
    if(!row)return null;
    const stored=JSON.parse(row.candidate);
    const selected=ids(stored.manifest);
    demand(same(subset(selected,row.revision),stored.manifest)&&digest(encodeManifest(stored.manifest))===row.sha,
      503,'catalog_mismatch');
    return {...stored,selected,hash:row.sha,plan:row.plan,base:row.base,changes:JSON.parse(row.changes),
      requested:row.requested,decided:row.decided};
  }
  function snapshot(intake){
    const active=load('active'),pending=load('pending'),previous=load('superseded');
    const count=db.prepare('SELECT count(*) n FROM e033_changes WHERE installation=?').get(installationId).n;
    const {paused,epoch,changed}=control();
    return {active,pending,previous:previous?.selected??null,paused:Boolean(paused),changed,intake,
      guard:{generation:term.generation,base:active?.hash??null,epoch,count,pending:pending?.hash??null,intakeEpoch:intake.epoch}};
  }
  function sync(){
    const active=load('active');
    approval.planRevision=active?.plan??null;
    approval.manifestSha256=active?.hash??null;
  }
  sync();
  function candidate(state,selected){
    demand(!state.pending&&state.guard.count<48,409,'pending_or_capacity');
    const parts=manifest.revision.split('.');
    parts[2]=String(Number(parts[2])+state.guard.count);
    const target=subset(selected,parts.join('.'));
    demand(!same(state.active?.selected,ids(target)),409,'no_change');
    const manifest_json=encodeManifest(target),hash=digest(manifest_json);
    const input={...proposal,base_sha256:state.guard.base,manifest_json,manifest_sha256:hash,
      samples:target.definitions.map(d=>proposal.samples[allowed.indexOf(d.id)])};
    const checked=validateProposal(input),{report}=checked;
    demand(report.dailyPoints<=maxDailyPoints&&report.series<=maxSeries,409,'quota_exceeded');
    const changes=state.active?compare(state.active,checked):{added:ids(target),removed:[],changed:[],
      seriesDelta:report.series,dailyPointsDelta:report.dailyPoints};
    return {input,preview:{hash,report:{revision:target.revision,series:report.series,dailyPoints:report.dailyPoints},
      selected:ids(target),changes}};
  }
  function act(role,action,body,intake){
    demand(current(),403,'invitation_inactive');
    const decision=action==='approve'||action==='reject';
    demand(role===(decision?'reviewer':'publisher'),403,'role_denied');
    const fields=decision?['hash']:action==='preview'?['selected']:action==='submit'?['selected','hash']:[];
    demand(exact(body,['guard',...fields]),400,'invalid_action');
    const state=snapshot(intake);
    demand(same(body.guard,state.guard),409,'stale_view');
    demand(!intake.businessPaused||!['submit','approve','resume'].includes(action),409,'operator_paused');
    if(decision){
      demand(state.pending&&body.hash===state.pending.hash,409,'pending_changed');
      const review=registry.inspect(reviewKey,body.hash);
      demand(review.receipt.base_sha256===state.guard.base&&same(review.manifest,state.pending.manifest),409,'stale_review');
      demand(current(),403,'invitation_inactive');
      registry.decide(reviewKey,body.hash,action);
      sync();
    }else if(action==='preview'||action==='submit'){
      const {input,preview}=candidate(state,body.selected);
      if(action==='preview')return {preview};
      demand(body.hash===preview.hash,409,'preview_changed');
      demand(current(),403,'invitation_inactive');
      registry.propose(publisher,input);
    }else{
      demand(['pause','resume'].includes(action)&&state.active&&state.paused===(action==='resume'),409,'invalid_transition');
      demand(db.prepare('UPDATE invite_control SET paused=?,epoch=epoch+1,changed=? WHERE id=1 AND epoch=?')
        .run(Number(action==='pause'),Date.now(),state.guard.epoch).changes===1,409,'stale_view');
    }
    return {updated:true};
  }
  function view(role,intake){
    const state=snapshot(intake);
    const report=state.active?registry.diagnostics(payload.reader,Date.now(),approval):null;
    const history=db.prepare('SELECT revision,state,requested,decided FROM e033_changes WHERE installation=? ORDER BY rowid DESC LIMIT 8')
      .all(installationId);
    return {...scope,...state,history,role,maxDailyPoints,maxSeries,expiresAt:term.expiresAt,keyGeneration:term.keyGeneration,
      lastStoredAt:report?.lastStoredAt??null,utcPoints:report?.utcPoints??null,
      series:report?.series.map(({definitionId,state,receivedAt})=>({definitionId,state,receivedAt}))??[],
      catalog:manifest.definitions.map(d=>({id:d.id,name:d.display_name,template:d.template,interval:d.interval_seconds,
        source:d.source_alias,unit:d.count_unit,version:d.version}))};
  }
  function review(intake){
    const {guard,pending}=snapshot(intake);
    if(!pending)return {pending:null};
    const {hash,selected,changes,report}=pending;
    return {guard,pending:{hash,selected,changes,report:{revision:pending.manifest.revision,
      series:report.series,dailyPoints:report.dailyPoints}}};
  }
  return {approval,act,view,review,accepting:()=>current()&&!control().paused&&!!approval.planRevision};
}
