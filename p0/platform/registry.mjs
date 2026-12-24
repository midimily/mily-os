// Isolated E033 service. Only the local operator can provision an installation.
// No credentials, tables or routes are shared with the deployed v1 receiver.
import {DatabaseSync} from 'node:sqlite';
import {createHash, randomBytes} from 'node:crypto';
import {chmodSync} from 'node:fs';
import {validateProposal} from '../../tools/monitoring-kit/exchange.mjs';
import {compare} from '../../tools/monitoring-kit/review.mjs';
import {Grants,roles} from './grants.mjs';
import {SelfCheck} from './self-check.mjs';
import {MetricStore} from './ingest.mjs';
import {reception} from './reception.mjs';
import {explain} from './insights.mjs';
import {checkEvidence,pilotScope} from '../../tools/monitoring-kit/pilot-policy.mjs';
import {checkBotWindow,botScope} from '../../tools/monitoring-kit/bot-source.mjs';
import {checkPilot,pilotPolicy,checkBot,botPolicy,botAudience} from './production.mjs';
import {isDeepStrictEqual} from 'node:util';

const sha = key => createHash('sha256').update(key).digest('hex');
const random = () => randomBytes(32).toString('hex');
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const name = value => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(value);
const bound = (n,low,high) => Number.isSafeInteger(n) && n>=low && n<=high;

function ensure(value,reason) { if (!value) throw Error(reason); }

export function validatePolicy(p) {
  ensure(p && name(p.businessId) && name(p.environment) && name(p.installationId) &&
    bound(p.ttlMs,1000,86400000) && bound(p.maxSeries,1,256) && bound(p.maxDailyPoints,1,100000) &&
    Array.isArray(p.sources) && p.sources.length>0 && p.sources.length<=128,'invalid_policy');
  for (const s of p.sources) {
    ensure(s && name(s.resource) && name(s.alias) && ['task.v1','ratio.v1'].includes(s.template) &&
      bound(s.minimumSeconds,60,86400) && (s.requiredId===undefined || name(s.requiredId)), 'invalid_policy');
  }
}

function checkScope(p, next) {
  const {manifest, report, environment} = next;
  ensure(manifest.project_key===p.businessId && environment===p.environment,'scope_denied');
  ensure(report.series<=p.maxSeries && report.dailyPoints<=p.maxDailyPoints,'quota_exceeded');
  const sourceMatches = (s,d) => s.resource===d.resource && s.alias===d.source_alias &&
    s.template===d.template && d.interval_seconds>=s.minimumSeconds;
  for (const resource of manifest.resources) {
    ensure(p.sources.some(s=>s.resource===resource.key),'resource_denied');
  }
  for (const def of manifest.definitions) {
    ensure(p.sources.some(s=>sourceMatches(s,def)),'source_denied');
  }
  for (const s of p.sources) {
    if (s.requiredId) ensure(manifest.definitions.some(d=>d.id===s.requiredId && sourceMatches(s,d)),
      'required_definition_missing');
  }
}

function receipt(p,row) {
  ensure(row,'change_not_found');
  return {format:1, project_key:p.businessId, environment:p.environment,
    base_sha256:row.base,manifest_sha256:row.sha,revision:row.revision,
    state:row.state,plan_revision:row.plan,reason:row.reason};
}
const decode = row => JSON.parse(row.candidate);

export function schemaDigest(db) {
  const schema=db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all();
  return sha(JSON.stringify(schema));
}

export class PlatformRegistry {
  static schemaDigest() {
    const empty=new PlatformRegistry(':memory:');
    try {return schemaDigest(empty.#db);} finally {empty.close();}
  }
  #db;
  #metrics;
  #monitor;
  #grants;
  #approval;
  constructor(filename,{clock=Date.now,testApproval,productionApproval}={}) {
    ensure(!testApproval||(!productionApproval&&(testApproval.environment==='test'||
      (testApproval.environment==='staging'&&testApproval.audience==='mily-os/resource-staging/v1'))),'scope_denied');
    if(productionApproval)(productionApproval.audience===botAudience?checkBot:checkPilot)(productionApproval);
    this.#approval=productionApproval??testApproval;
    const db=this.#db=new DatabaseSync(filename);
    try {
      if (filename!==':memory:') chmodSync(filename,0o600);
      db.exec(`
        PRAGMA foreign_keys=ON;
        PRAGMA busy_timeout=1500;
        PRAGMA synchronous=FULL;
        PRAGMA max_page_count=16384;
        CREATE TABLE IF NOT EXISTS e033_scopes(
          installation TEXT PRIMARY KEY, business TEXT NOT NULL, environment TEXT NOT NULL,
          policy TEXT NOT NULL, UNIQUE(business,environment)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS e033_roles(
          installation TEXT NOT NULL REFERENCES e033_scopes(installation), role TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE, PRIMARY KEY(installation,role)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS e033_usage(
          installation TEXT PRIMARY KEY REFERENCES e033_scopes(installation),
          utc_day INTEGER NOT NULL, points INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS e033_activity(
          installation TEXT PRIMARY KEY REFERENCES e033_scopes(installation),
          plan TEXT NOT NULL, received INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS e033_changes(
          installation TEXT NOT NULL REFERENCES e033_scopes(installation),
          sha TEXT NOT NULL, revision TEXT NOT NULL, base TEXT, plan TEXT UNIQUE,
          candidate TEXT NOT NULL, changes TEXT NOT NULL, reason TEXT,
          state TEXT NOT NULL CHECK(state IN ('pending','rejected','active','superseded')),
          requested INTEGER NOT NULL, decided INTEGER,
          PRIMARY KEY(installation,sha), UNIQUE(installation,revision)
        ) STRICT;
        CREATE UNIQUE INDEX IF NOT EXISTS e033_one_plan ON e033_changes(installation) WHERE state='active';
      `);
      this.#grants=new Grants(db,clock);
      this.#metrics=new MetricStore(db);
      this.#monitor=new SelfCheck(db,filename);
    } catch (error) { db.close(); throw error; }
  }
  close() { this.#db.close(); }
  tick(now=Date.now()) { return this.#monitor.tick(now); }
  selfCheck(token,now=Date.now()) {
    return this.#with(token,['reader'],()=>this.#monitor.report(now));
  }

  #atomic(fn) {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result=fn();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK');
      throw error;
    }
  }
  // Bootstrap and revocation are operator-only operations, never HTTP actions.
  #offline(policy,role) {
    const a=this.#approval;
    if(!a)return;
    if(a.environment==='production'){
      const {granted,limited,...base}=policy;
      ensure(!limited&&isDeepStrictEqual(base,a.audience===botAudience?botPolicy():pilotPolicy()),'scope_denied');
    }
    ensure(policy.environment===a.environment&&policy.businessId===a.businessId&&
      policy.installationId===a.installationId&&policy.sources.every(s=>a.resources.includes(s.resource)),'scope_denied');
    if(role==='collector'||role==='reader'){
      const h=role==='collector'?a.collectorDigest:a.readerDigest;
      ensure(digest(h),'invalid_offline_grant');
      return h;
    }
  }
  enroll(policy) {
    validatePolicy(policy);
    return this.#atomic(()=>{
      const {installationId:id,businessId,environment}=policy;
      this.#db.prepare('INSERT INTO e033_scopes VALUES (?,?,?,?)').run(id,businessId,environment,JSON.stringify(policy));
      const keys={};
      for (const role of roles) {
        keys[role]=this.#grants.issue(policy,role,{generation:0},'enroll',this.#offline(policy,role));
      }
      return keys;
    });
  }
  grantHistory(id,role) { return this.#grants.history(id,role); }
  issue(id,role,options,persist) {
    return this.#atomic(()=>{
      const row=this.#db.prepare('SELECT policy FROM e033_scopes WHERE installation=?').get(id);
      ensure(row && name(id),'scope_denied');
      ensure(['rotate','grant'].includes(options?.action),'invalid_action');
      const policy=JSON.parse(row.policy);
      const key=this.#grants.issue(policy,role,options,options.action,this.#offline(policy,role));
      if(persist) ensure(persist(key)===undefined,'invalid_persistence');
      return key;
    });
  }
  revoke(installation,role) {
    ensure(name(installation) && roles.includes(role),'invalid_role');
    return this.#atomic(()=>{
      const changes=this.#grants.revoke(installation,role);
      if (changes && ['publisher','reviewer','collector'].includes(role)) {
        this.#db.prepare("UPDATE e033_changes SET state='rejected',reason='grant_revoked',decided=? WHERE installation=? AND state='pending'")
          .run(Date.now(),installation);
      }
      return changes;
    });
  }
  #with(token, allowed, fn) {
    ensure(digest(token),'unauthorized');
    return this.#atomic(()=>{
      const row=this.#db.prepare('SELECT role,policy FROM e033_roles JOIN e033_scopes USING(installation) WHERE token_hash=?').get(sha(token));
      ensure(row,'unauthorized');
      ensure(allowed.includes(row.role),'role_denied');
      return fn(this.#grants.authorize(JSON.parse(row.policy),row.role));
    });
  }
  #find(id,hash) {
    ensure(digest(hash),'invalid_digest');
    return this.#db.prepare('SELECT * FROM e033_changes WHERE installation=? AND sha=?').get(id,hash);
  }
  #active(id) {
    return this.#db.prepare("SELECT * FROM e033_changes WHERE installation=? AND state='active'").get(id);
  }

  #requireParticipants(id) {
    ensure(['publisher','reviewer','collector'].every(role=>this.#grants.current(id,role)),'grant_revoked');
  }
  propose(token,proposal) {
    return this.#with(token,['publisher'],p=>{
      const next=validateProposal(proposal);
      checkScope(p,next);
      const id=p.installationId;
      const {manifest,sha256:hash,baseSha256:base,report}=next;
      const existing=this.#find(id,hash);
      if (existing) {
        ensure(existing.base===base,'base_conflict');
        return receipt(p,existing);
      }
      this.#requireParticipants(id);
      const active=this.#active(id);
      ensure((active?.sha ?? null)===base,'base_conflict');
      ensure(!this.#db.prepare('SELECT 1 FROM e033_changes WHERE installation=? AND revision=?')
        .get(id,manifest.revision),'revision_conflict');
      // Bounded lab store. Refuse new changes without damaging the current plan or its history.
      ensure(this.#db.prepare('SELECT COUNT(*) n FROM e033_changes WHERE installation=?').get(id).n<48,'change_capacity');
      const changes=active ? compare(decode(active),next) : {
        from:null,to:manifest.revision,added:manifest.definitions.map(d=>d.id),changed:[],removed:[],
        seriesDelta:report.series,dailyPointsDelta:report.dailyPoints,reviewReasons:['initial_binding']
      };
      // A retired identifier must still respect its historical type and version.
      if (active && changes.added.length) {
        const pending=new Set(changes.added);
        for (const old of this.#db.prepare("SELECT candidate FROM e033_changes WHERE installation=? AND state='superseded' ORDER BY rowid DESC").iterate(id)) {
          const previous=decode(old);
          const previousDefs=previous.manifest.definitions.filter(d=>pending.has(d.id));
          if (!previousDefs.length) continue;
          previous.manifest.definitions=previousDefs;
          compare(previous,next);
          for (const def of previousDefs) pending.delete(def.id);
          if (!pending.size) break;
        }
      }
      // Never retain supplied fixture bodies or their individual counts.
      const candidate=JSON.stringify({manifest,report:{sha256:hash,revision:manifest.revision,
        series:report.series,dailyPoints:report.dailyPoints}});
      this.#db.prepare(`INSERT INTO e033_changes
        (installation,sha,revision,base,candidate,changes,state,requested) VALUES(?,?,?,?,?,?,'pending',?)`)
        .run(id,hash,manifest.revision,base,candidate,JSON.stringify(changes),Date.now());
      return receipt(p,this.#find(id,hash));
    });
  }
  status(token,hash) {
    return this.#with(token,['publisher','reviewer','collector'],p=>{
      const row=hash===undefined ? this.#active(p.installationId) : this.#find(p.installationId,hash);
      if (hash===undefined) ensure(row,'no_active_plan');
      return receipt(p,row);
    });
  }
  // A collector at the HTTPS boundary is pinned to one operator-selected installation.
  // Authorize before reading its body and again when committing the batch.
  #approved(p,approval,active=this.#active(p.installationId)) {
    ensure(active,'no_active_plan');
    if(approval) {
      const {businessId,environment,installationId,planRevision,manifestSha256,resources}=approval;
      ensure(p.businessId===businessId&&p.environment===environment&&p.installationId===installationId&&
        p.granted.every(key=>resources.includes(key)),'scope_denied');
      ensure(active.plan===planRevision&&active.sha===manifestSha256,'plan_mismatch');
    }
    return active;
  }
  collectorPlan(token,{businessId,environment,installationId},approval) {
    return this.#with(token,['collector'],p=>{
      ensure(p.businessId===businessId && p.environment===environment &&
        p.installationId===installationId,'scope_denied');
      return receipt(p,this.#approved(p,approval));
    });
  }
  inspect(token,hash) {
    return this.#with(token,['reviewer'],p=>{
      const row=this.#find(p.installationId,hash);
      const result=receipt(p,row);
      return {receipt:result,...decode(row),changes:JSON.parse(row.changes)};
    });
  }
  decide(token,hash,decision) {
    return this.#with(token,['reviewer'],p=>{
      const id=p.installationId, row=this.#find(id,hash);
      ensure(row,'change_not_found');
      ensure(decision==='approve'||decision==='reject','invalid_decision');
      const accept=decision==='approve';
      if (row.state===(accept?'active':'rejected')) return receipt(p,row);
      ensure(row.state==='pending','decision_conflict');
      const now=Date.now();
      if (accept) {
        this.#requireParticipants(id);
        const active=this.#active(id);
        ensure((active?.sha ?? null)===row.base,'base_conflict');
        const previous=active && this.#binding(p);
        checkScope(p,{...decode(row),environment:p.environment});
        this.#db.prepare("UPDATE e033_changes SET state='superseded' WHERE installation=? AND state='active'").run(id);
        const a=this.#approval;
        if(a) {
          this.#offline(p,'collector');
          ensure(!active&&a.manifestSha256===hash&&digest(a.planRevision),'plan_mismatch');
        }
        this.#db.prepare("UPDATE e033_changes SET state='active',plan=?,decided=? WHERE installation=? AND sha=?")
          .run(a?.planRevision??random(),now,id,hash);
        if (previous) this.#metrics.carry(previous,this.#binding(p));
        this.#db.prepare("UPDATE e033_changes SET state='rejected',reason='base_conflict',decided=? WHERE installation=? AND state='pending'").run(now,id);
      } else {
        this.#db.prepare("UPDATE e033_changes SET state='rejected',reason='review_rejected',decided=? WHERE installation=? AND sha=?")
          .run(now,id,hash);
      }
      return receipt(p,this.#find(id,hash));
    });
  }
  #binding(p,active=this.#active(p.installationId)) {
    ensure(active,'no_active_plan');
    const {businessId,environment,installationId,ttlMs}=p;
    return {businessId,environment,installationId,ttlMs,planRevision:active.plan,manifest:decode(active).manifest};
  }
  accept(token,batch,now=Date.now(),approval,onStored) {
    const updated=[];
    const receipt=this.#with(token,['collector'],p=>{
      if(p.limited) ensure(Array.isArray(batch?.events)&&batch.events.every(e=>p.granted.includes(e?.resource_key)),'resource_denied');
      const ack=this.#metrics.accept(this.#binding(p,this.#approved(p,approval)),batch,now,updated);
      if(p.environment==='production'&&p.installationId===pilotScope.installationId&&p.businessId===pilotScope.businessId)
        checkEvidence(batch);
      if(p.environment==='production'&&p.installationId===botScope.installationId&&p.businessId===botScope.businessId)
        checkBotWindow(batch);
      if (ack.status==='duplicate') return ack;
      // The charge and evidence commit together. A plan change cannot reset an installation's budget.
      const day=Math.floor(now/86400000);
      const last=this.#db.prepare('SELECT utc_day,points FROM e033_usage WHERE installation=?').get(p.installationId);
      ensure(!last || day>=last.utc_day,'clock_regression');
      const points=(last?.utc_day===day ? last.points : 0)+batch.events.length;
      ensure(points<=p.maxDailyPoints,'write_limit');
      this.#db.prepare('INSERT OR REPLACE INTO e033_usage VALUES (?,?,?)').run(p.installationId,day,points);
      this.#db.prepare('INSERT OR REPLACE INTO e033_activity VALUES (?,?,?)').run(p.installationId,ack.plan_revision,now);
      return ack;
    });
    if(updated.length)try{onStored?.(receipt.plan_revision,updated,now);}catch{/* best effort after commit */}
    return receipt;
  }
  read(token,now=Date.now()) {
    return this.#with(token,['reader'],p=>this.#metrics.read(this.#binding(p),now,p.granted));
  }
  dashboard(token,now=Date.now(),approval) {
    return this.#with(token,['reader'],p=>{
      const binding=this.#binding(p,this.#approved(p,approval));
      const view=this.#metrics.read(binding,now,p.granted);
      const names=new Map(binding.manifest.definitions.map(d=>[d.id,d.display_name]));
      const deadline=approval?{authorizationExpiresAt:Math.min(approval.expiresAt,
        this.#grants.history(p.installationId,'reader')[0].expires)}:{};
      return {...view,...deadline,checks:view.checks.map(c=>({...c,name:names.get(c.definitionId)}))};
    });
  }
  resourceScope(reader,approval) {
    return this.#with(reader,['reader'],p=>{
      if(approval) this.#approved(p,approval);
      return {businessId:p.businessId,environment:p.environment,installationId:p.installationId,resources:p.granted};
    });
  }
  permitsAnalysis(token,{businessId,environment,installationId,resources}) {
    return this.#with(token,['analyst'],p=>p.businessId===businessId&&p.environment===environment&&
      p.installationId===installationId&&Array.isArray(resources)&&p.granted.every(key=>resources.includes(key)));
  }
  #collector(id) {
    return this.#grants.current(id,'collector');
  }
  reception(token,now=Date.now()) {
    return this.#with(token,['reader'],p=>{
      ensure(!p.limited,'resource_denied');
      return this.#delivery(p,now,this.#active(p.installationId)).report;
    });
  }
  #delivery(p,now,active) {
    const id=p.installationId,binding=this.#binding(p,active);
    const snapshot=this.#metrics.read(binding,now,p.granted);
    let lastStoredAt=null,used=null;
    if(!p.limited) {
      const last=this.#db.prepare('SELECT received FROM e033_activity WHERE installation=? AND plan=?').get(id,active.plan);
      lastStoredAt=last?.received??null;
      const usage=this.#db.prepare('SELECT utc_day,points FROM e033_usage WHERE installation=?').get(id);
      const day=Math.floor(now/86400000);
      used=!usage || usage.utc_day<day ? 0 : usage.utc_day===day ? usage.points : null;
    }
    const report=reception({binding,snapshot,activatedAt:active.decided,authorized:this.#collector(id)??[],
      lastStoredAt,used,limit:p.maxDailyPoints});
    return {binding,snapshot,report};
  }
  diagnostics(token,now,approval) {
    return this.#with(token,['reader'],p=>{
      const active=this.#approved(p,approval);
      const {binding,snapshot,report}=this.#delivery(p,now,active);
      const names=new Map(binding.manifest.definitions.map(d=>[d.id,d.display_name]));
      const authorizationExpiresAt=Math.min(approval.expiresAt,this.#grants.history(p.installationId,'reader')[0].expires);
      const series=report.series.map((row,i)=>{
        const {definitionVersion,resourceKey,template,observedAt}=snapshot.checks[i];
        return {...row,definitionVersion,resourceKey,template,observedAt,name:names.get(row.definitionId)};
      });
      // A restricted reader cannot infer installation traffic from its last receipt or quota.
      return {authorizationExpiresAt,series,registration:report.registration,
        ...(!p.limited?{lastStoredAt:report.lastStoredAt,utcPoints:report.utcPoints,planRevision:active.plan,
          plan:this.#planSummary(active,p)}:{})};
    });
  }
  #planSummary(active,p) {
    const {report,manifest}=decode(active),diff=JSON.parse(active.changes);
    const visible=id=>manifest.definitions.some(d=>d.id===id&&p.granted.includes(d.resource));
    return {revision:active.revision,manifestSha256:active.sha,activatedAt:active.decided,
      dailyPoints:report.dailyPoints,series:report.series,seriesLimit:p.maxSeries,
      added:diff.added.filter(visible),changed:diff.changed.filter(visible)};
  }
  explain(token,now=Date.now()) {
    return this.#with(token,['analyst'],p=>{
      const active=this.#collector(p.installationId);
      ensure(active,'grant_revoked');
      const allowed=p.granted.filter(key=>active.includes(key));
      ensure(allowed.length,'resource_denied');
      return explain(this.#metrics.read(this.#binding(p),now,allowed));
    });
  }
}
