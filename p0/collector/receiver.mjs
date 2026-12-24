import {DatabaseSync} from 'node:sqlite';
import {createHash,randomBytes} from 'node:crypto';
import {chmodSync} from 'node:fs';
import {demand,identifier} from '../identity/policy.mjs';
import {validateApplication,validatePlan} from './application-protocol.mjs';
import {applicationView} from './application-view.mjs';
import {validateSample,metricNames} from './protocol.mjs';
import {assessHealth} from '../../packages/monitoring-domain/src/health.ts';
const digest=s=>createHash('sha256').update(s).digest('hex');
export class HostReceiver {
 #db;
 #onStored;
 #archive;
 constructor(path,onStored,archive){this.#onStored=onStored;this.#archive=archive;this.#db=new DatabaseSync(path);try{const version=this.#db.prepare('PRAGMA user_version').get().user_version;demand(version===0||version===2,503,'unsupported_receiver_schema');this.#db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA max_page_count=16384; PRAGMA busy_timeout=1000;
 CREATE TABLE IF NOT EXISTS installations(id TEXT PRIMARY KEY, business TEXT NOT NULL, environment TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, enabled INTEGER NOT NULL, ttl INTEGER NOT NULL, UNIQUE(business,environment)) STRICT;
 CREATE TABLE IF NOT EXISTS samples(installation TEXT NOT NULL REFERENCES installations(id), stream TEXT NOT NULL, sequence INTEGER NOT NULL, observed INTEGER NOT NULL, received INTEGER NOT NULL, digest TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(installation,stream,sequence)) STRICT;
 CREATE INDEX IF NOT EXISTS samples_latest ON samples(installation,observed DESC,received DESC);
 CREATE TABLE IF NOT EXISTS application_plans(installation TEXT PRIMARY KEY REFERENCES installations(id), body TEXT NOT NULL) STRICT;
 CREATE TABLE IF NOT EXISTS application_samples(installation TEXT NOT NULL REFERENCES installations(id), stream TEXT NOT NULL, sequence INTEGER NOT NULL, observed INTEGER NOT NULL, received INTEGER NOT NULL, digest TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(installation,stream,sequence)) STRICT;
 CREATE INDEX IF NOT EXISTS application_latest ON application_samples(installation,observed DESC,received DESC);
 PRAGMA user_version=2;`);archive?.prepareArchive(this.#db);if(path!==':memory:')chmodSync(path,0o600)}catch(e){this.#db.close();throw e}}
 close(){this.#db.close()}
 provision({id,businessId,environment,ttlMs},persist=()=>{}){identifier(id);identifier(businessId);identifier(environment);demand(Number.isSafeInteger(ttlMs)&&ttlMs>=1000&&ttlMs<=300000,400,'invalid_host_ttl');demand(this.#db.prepare('SELECT count(*) n FROM installations').get().n<100,503,'installation_capacity');const token='mi_'+randomBytes(32).toString('base64url');this.#db.exec('BEGIN IMMEDIATE');try{this.#db.prepare('INSERT INTO installations VALUES(?,?,?,?,1,?)').run(id,businessId,environment,digest(token),ttlMs);persist(token);this.#db.exec('COMMIT');return token}catch(e){this.#db.exec('ROLLBACK');throw e}}
 revoke(id){identifier(id);this.#db.prepare('UPDATE installations SET enabled=0 WHERE id=?').run(id)}
 #installation(token){demand(typeof token==='string'&&/^mi_[A-Za-z0-9_-]{43}$/.test(token),401,'installation_invalid');const row=this.#db.prepare('SELECT * FROM installations WHERE token_hash=? AND enabled=1').get(digest(token));demand(row,401,'installation_invalid');return row}
 authenticate(token){return this.#installation(token).id}
 // Discover configured streams without reading samples. Revoked installations
 // remain visible so the console can explain why it no longer has evidence.
 installationProfile({businessId,environment}){
  identifier(businessId);identifier(environment);
  const row=this.#db.prepare(`SELECT p.installation FROM installations i
    LEFT JOIN application_plans p ON p.installation=i.id WHERE i.business=? AND i.environment=?`).get(businessId,environment);
  return !row?'none':row.installation?'application':'host';
 }
 activeId({businessId,environment}){
  identifier(businessId);identifier(environment);
  return this.#db.prepare('SELECT id FROM installations WHERE business=? AND environment=? AND enabled=1').get(businessId,environment)?.id??null;
 }
 // Arrival order and effective observation order can differ after offline replay.
 arrivals({businessId,environment}){
  identifier(businessId);identifier(environment);
  const row=this.#db.prepare('SELECT id FROM installations WHERE business=? AND environment=? AND enabled=1').get(businessId,environment);
  if(!row)return null;
  const read=table=>{
    const stats=this.#db.prepare(`SELECT count(*) AS rows,max(received) AS lastStoredAt FROM ${table} WHERE installation=?`).get(row.id);
    if(this.#archive)stats.archive=this.#archive.archiveStats(this.#db,table);
    return stats;
  };
  return {installationId:row.id,host:read('samples'),application:read('application_samples')};
 }
 configureApplication(id,plan){identifier(id);const p=validatePlan(plan);this.#db.prepare('INSERT INTO application_plans VALUES(?,?)').run(id,JSON.stringify(p))}
 accept(token,value,now=Date.now()){return this.#accept(token,value,now,false)}
 acceptApplication(token,value,now=Date.now()){return this.#accept(token,value,now,true)}
 #accept(token,value,now,application){
 const table=application?'application_samples':'samples';
 const sample=(application?validateApplication:validateSample)(value),body=JSON.stringify(sample),sha=digest(body);demand(Buffer.byteLength(body)<=4096,400,'sample_too_large');
 this.#db.exec('BEGIN IMMEDIATE');try{
  const installation=this.#installation(token);
  if(application){const plan=this.#db.prepare('SELECT body FROM application_plans WHERE installation=?').get(installation.id);demand(plan,403,'application_not_configured');const p=JSON.parse(plan.body);demand(sample.values.healthProfile===p.healthProfile&&sample.values.service.unit===p.serviceUnit&&(!sample.values.task||sample.values.task.task_key===p.taskKey),403,'application_scope_mismatch')}
  const old=this.#db.prepare(`SELECT digest FROM ${table} WHERE installation=? AND stream=? AND sequence=?`).get(installation.id,sample.stream_id,sample.sequence)
    ??this.#archive?.archived(this.#db,table,sample);
  if(old)demand(old.digest===sha,409,'sample_conflict');
  else{
   if(this.#archive)this.#archive.rotateRows(this.#db,table,installation.id);
   else demand(this.#db.prepare(`SELECT count(*) n FROM ${table} WHERE installation=?`).get(installation.id).n<5000,503,'receiver_capacity');
   this.#db.prepare(`INSERT INTO ${table} VALUES(?,?,?,?,?,?,?)`).run(installation.id,sample.stream_id,sample.sequence,sample.observed_at,now,sha,body);
  }
  this.#db.exec('COMMIT');
  if(!old&&this.#onStored)try{
   const {id,business,environment}=installation;
   this.#onStored({id,business,environment},application,sample,now);
  }catch{/* A derived view cannot invalidate the primary receipt. */}
  return{stream_id:sample.stream_id,sequence:sample.sequence,status:old?'duplicate':'stored'};
 }catch(e){this.#db.exec('ROLLBACK');throw e}
 }
 readApplication(scope,now=Date.now()){
  identifier(scope.businessId);identifier(scope.environment);const i=this.#db.prepare('SELECT * FROM installations WHERE business=? AND environment=?').get(scope.businessId,scope.environment);
  const p=i?this.#db.prepare('SELECT body FROM application_plans WHERE installation=?').get(i.id):null;
  const row=i?.enabled&&p?this.#db.prepare('SELECT * FROM application_samples WHERE installation=? ORDER BY min(observed,received) DESC,received DESC,rowid DESC LIMIT 1').get(i.id):null;
  return applicationView(scope,i,p?JSON.parse(p.body):null,row,now);
 }
 read(scope,now=Date.now()){
  identifier(scope.businessId);identifier(scope.environment);
  const i=this.#db.prepare('SELECT * FROM installations WHERE business=? AND environment=?').get(scope.businessId,scope.environment);
  const expected=metricNames.map(id=>({id,required:true,critical:id!=='uptime',applicable:true,ttlMs:i?.ttl??180000}));
  const row=i?.enabled?this.#db.prepare('SELECT * FROM samples WHERE installation=? ORDER BY min(observed,received) DESC,received DESC,rowid DESC LIMIT 1').get(i.id):null;
  const data=row?JSON.parse(row.body):null;
  const observations=data?metricNames.map(id=>({checkId:id,observedAt:row.observed,receivedAt:row.received,quality:data.values[id]===null?'invalid':row.observed>row.received+5000?'clock_skew':'valid',outcome:data.values[id]!==null&&(id==='uptime'||data.values[id]<=(id==='cpu'?0.95:0.9))?'pass':'fail',evidenceId:`${i.id}:${row.stream}:${row.sequence}`})):[];
  const assessment=assessHealth(expected,observations,now);
  return{scope:{...scope},dataMode:'installed_host',summaryScope:'host-only',source:{installationId:i?.id??null,state:!i?'not_connected':i.enabled?'enabled':'revoked',interfaces:['/proc/stat','/proc/meminfo','/proc/uptime','statfs:/']},evaluatedAt:now,health:assessment.status,coverage:{expected:5,applicable:5,fresh:assessment.checks.filter(c=>c.reason==='fresh').length},checks:expected.map((c,n)=>({...c,...assessment.checks[n],observedAt:row?.observed??null,receivedAt:row?.received??null,value:data?.values[c.id]??null}))};
 }
}
