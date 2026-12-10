import { DatabaseSync } from 'node:sqlite';
import { assessHealth } from '../../packages/monitoring-domain/src/health.ts';
import { demand, identifier } from './policy.mjs';
const exact=(value,keys)=>value && typeof value==='object' && !Array.isArray(value) && Object.keys(value).length===keys.length && keys.every(k=>Object.hasOwn(value,k));
const scopeKeys=['businessId','environment'];
const checkKeys=['id','required','critical','applicable','ttlMs'];
const observationKeys=['checkId','observedAt','receivedAt','quality','outcome','evidenceId'];
const integer=value=>Number.isSafeInteger(value)&&value>=0;
function scope(value){demand(exact(value,scopeKeys),400,'invalid_monitor_scope');scopeKeys.forEach(k=>identifier(value[k]));return [value.businessId,value.environment]}
/** P0 synthetic repository. Only trusted local provisioning can write; no HTTP ingestion or Agent writes. */
export class MonitoringStore {
  #db;
  constructor(path){
    this.#db=new DatabaseSync(path);
    try {
      const version=this.#db.prepare('PRAGMA user_version').get().user_version;
      demand(version===0||version===1,503,'unsupported_monitor_schema');
      this.#db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1000;
        BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS expected_checks(business TEXT NOT NULL, environment TEXT NOT NULL, id TEXT NOT NULL,
          required INTEGER NOT NULL, critical INTEGER NOT NULL, applicable INTEGER NOT NULL, ttl INTEGER NOT NULL,
          PRIMARY KEY(business,environment,id)) STRICT;
        CREATE TABLE IF NOT EXISTS observations(business TEXT NOT NULL, environment TEXT NOT NULL, check_id TEXT NOT NULL,
          observed INTEGER NOT NULL, received INTEGER NOT NULL, quality TEXT NOT NULL, outcome TEXT NOT NULL, evidence TEXT NOT NULL,
          PRIMARY KEY(business,environment,check_id),
          FOREIGN KEY(business,environment,check_id) REFERENCES expected_checks(business,environment,id)) STRICT;
        PRAGMA user_version=1; COMMIT;`);
    }catch(error){this.#db.close();throw error}
  }
  #transaction(fn){this.#db.exec('BEGIN IMMEDIATE');try{const result=fn();this.#db.exec('COMMIT');return result}catch(error){this.#db.exec('ROLLBACK');throw error}}
  configure(binding,checks){
    const args=scope(binding);
    demand(Array.isArray(checks)&&checks.length<=100,400,'invalid_expected_checks');
    const ids=new Set();
    for(const check of checks){
      demand(exact(check,checkKeys)&&['required','critical','applicable'].every(k=>typeof check[k]==='boolean')&&integer(check.ttlMs)&&check.ttlMs>0&&check.ttlMs<=86400000,400,'invalid_expected_checks');
      identifier(check.id);demand(!ids.has(check.id),400,'invalid_expected_checks');ids.add(check.id);
    }
    // Reconfiguration invalidates old observations; it cannot relabel old passes as new coverage.
    this.#transaction(()=>{
      this.#db.prepare('DELETE FROM observations WHERE business=? AND environment=?').run(...args);
      this.#db.prepare('DELETE FROM expected_checks WHERE business=? AND environment=?').run(...args);
      const insert=this.#db.prepare('INSERT INTO expected_checks VALUES(?,?,?,?,?,?,?)');
      for(const c of checks)insert.run(...args,c.id,+c.required,+c.critical,+c.applicable,c.ttlMs);
    });
  }
  record(binding,observation){
    const args=scope(binding),o=observation;
    demand(exact(o,observationKeys)&&integer(o.observedAt)&&integer(o.receivedAt)&&['valid','invalid','clock_skew'].includes(o.quality)&&['pass','fail'].includes(o.outcome),400,'invalid_observation');
    identifier(o.checkId);identifier(o.evidenceId);
    return this.#transaction(()=>{
      demand(this.#db.prepare('SELECT 1 FROM expected_checks WHERE business=? AND environment=? AND id=?').get(...args,o.checkId),404,'check_not_configured');
      const old=this.#db.prepare('SELECT * FROM observations WHERE business=? AND environment=? AND check_id=?').get(...args,o.checkId);
      if(old){
        if(o.observedAt<old.observed)return {status:'older'};
        if(o.observedAt===old.observed){
          demand(old.quality===o.quality&&old.outcome===o.outcome&&old.evidence===o.evidenceId,409,'observation_conflict');
          return {status:'duplicate'}; // Duplicate receipt must not renew freshness.
        }
      }
      this.#db.prepare(`INSERT INTO observations VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(business,environment,check_id)
        DO UPDATE SET observed=excluded.observed,received=excluded.received,quality=excluded.quality,outcome=excluded.outcome,evidence=excluded.evidence`)
        .run(...args,o.checkId,o.observedAt,o.receivedAt,o.quality,o.outcome,o.evidenceId);
      return {status:'stored'};
    });
  }
  read(binding,now){
    const args=scope(binding);demand(integer(now),400,'invalid_evaluation_time');
    return this.#transaction(()=>{
      const expected=this.#db.prepare('SELECT * FROM expected_checks WHERE business=? AND environment=? ORDER BY id LIMIT 101').all(...args)
        .map(c=>({id:c.id,required:!!c.required,critical:!!c.critical,applicable:!!c.applicable,ttlMs:c.ttl}));
      demand(expected.length<=100,503,'monitor_capacity_exceeded');
      const observations=this.#db.prepare('SELECT * FROM observations WHERE business=? AND environment=? ORDER BY check_id LIMIT 101').all(...args)
        .map(o=>({checkId:o.check_id,observedAt:o.observed,receivedAt:o.received,quality:o.quality,outcome:o.outcome,evidenceId:o.evidence}));
      const health=assessHealth(expected,observations,now);
      return {scope:{...binding},dataMode:'synthetic',evaluatedAt:now,health:health.status,
        coverage:{expected:expected.length,applicable:expected.filter(c=>c.applicable).length,fresh:health.checks.filter(c=>c.reason==='fresh').length},
        checks:expected.map((c,i)=>{const o=observations.find(o=>o.checkId===c.id);return {...c,...health.checks[i],observedAt:o?.observedAt??null,receivedAt:o?.receivedAt??null}})};
    });
  }
  close(){this.#db.close()}
}
