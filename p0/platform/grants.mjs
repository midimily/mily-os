// Operator-owned grants. Generation is a compare-and-swap guard, never a credential.
// A restored database has audit records but no live credentials.
import {createHash,randomBytes} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {pilotPolicy,botPolicy} from './production.mjs';

export const roles=['publisher','reviewer','collector','reader','analyst'];
const DAY=86400000;
function ensure(ok,reason) { if(!ok) throw Error(reason); }
const hash=key=>createHash('sha256').update(key).digest('hex');
const resourcesOf=p=>[...new Set(p.sources.map(s=>s.resource))].sort();

export class Grants {
  #db;
  #clock;
  constructor(db,clock) {
    this.#db=db;
    this.#clock=clock;
    db.exec(`CREATE TABLE IF NOT EXISTS e033_authorizations(
      installation TEXT NOT NULL REFERENCES e033_scopes(installation),role TEXT NOT NULL,
      generation INTEGER NOT NULL,action TEXT NOT NULL,issued INTEGER NOT NULL,
      expires INTEGER NOT NULL,resources TEXT NOT NULL,
      PRIMARY KEY(installation,role,generation)
    ) STRICT;`);
  }
  history(id,role) {
    ensure(roles.includes(role),'invalid_role');
    return this.#db.prepare(`SELECT generation,action,issued,expires,resources FROM e033_authorizations
      WHERE installation=? AND role=? ORDER BY generation DESC LIMIT 64`).all(id,role)
      .map(row=>({...row,resources:JSON.parse(row.resources)}));
  }
  issue(policy,role,{generation,resources,ttlMs=30*DAY},action,offlineDigest) {
    const id=policy.installationId, db=this.#db, now=this.#clock();
    const last=this.history(id,role)[0];
    ensure((last?.generation??0)===generation,'grant_conflict');
    ensure(!last||last.issued<=now,'clock_regression');
    const existing=db.prepare('SELECT 1 FROM e033_roles WHERE installation=? AND role=?').get(id,role);
    ensure(action==='rotate'?existing:!existing,'grant_conflict');
    const allowed=resourcesOf(policy);
    const selected=resources===undefined?(last?.resources??allowed):resources;
    ensure(Array.isArray(selected)&&selected.length>0&&new Set(selected).size===selected.length&&
      selected.every(r=>allowed.includes(r)),'resource_denied');
    ensure(['reader','analyst','collector'].includes(role)||selected.length===allowed.length,'resource_denied');
    ensure(Number.isSafeInteger(ttlMs)&&ttlMs>=60000&&ttlMs<=90*DAY,'invalid_grant_ttl');
    // The offline installer may import only a verifier. The collector
    // credential itself never needs to travel to the platform during setup.
    if(offlineDigest!==undefined)ensure((['test','staging'].includes(policy.environment)||isDeepStrictEqual(policy,pilotPolicy())||isDeepStrictEqual(policy,botPolicy()))&&
      ['reader','collector'].includes(role)&&
      /^[0-9a-f]{64}$/.test(offlineDigest),'invalid_offline_grant');
    const key=offlineDigest===undefined?randomBytes(32).toString('hex'):undefined;
    db.prepare('INSERT INTO e033_roles VALUES(?,?,?) ON CONFLICT(installation,role) DO UPDATE SET token_hash=excluded.token_hash')
      .run(id,role,offlineDigest??hash(key));
    this.#record(id,role,generation+1,action,now,now+ttlMs,[...selected].sort());
    return key;
  }
  #record(id,role,version,action,issued,expires,resources) {
    this.#db.prepare('INSERT INTO e033_authorizations VALUES(?,?,?,?,?,?,?)')
      .run(id,role,version,action,issued,expires,JSON.stringify(resources));
    this.#db.prepare('DELETE FROM e033_authorizations WHERE installation=? AND role=? AND generation<=?')
      .run(id,role,version-64);
  }
  revoke(id,role) {
    const history=this.history(id,role)[0];
    const changes=this.#db.prepare('DELETE FROM e033_roles WHERE installation=? AND role=?').run(id,role).changes;
    if(changes) this.#record(id,role,(history?.generation??0)+1,'revoke',this.#clock(),0,history?.resources??[]);
    return changes;
  }
  current(id,role) {
    const last=this.#db.prepare(`SELECT issued,expires,resources,action FROM e033_authorizations
      JOIN e033_roles USING(installation,role) WHERE installation=? AND role=?
      ORDER BY generation DESC LIMIT 1`).get(id,role);
    const now=this.#clock();
    return last&&last.action!=='revoke'&&last.issued<=now&&last.expires>now?JSON.parse(last.resources):null;
  }
  authorize(p,role) {
    const granted=this.current(p.installationId,role);
    ensure(granted,'unauthorized');
    return {...p,granted,limited:granted.length!==resourcesOf(p).length};
  }
}
