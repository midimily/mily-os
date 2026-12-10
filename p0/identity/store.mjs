import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { AUDIENCE, ISSUER, SESSION_SECONDS, TICKET_SECONDS, demand, identifier, validateClaims, logoutRequestId } from './policy.mjs';
import { bindingSpec, workspaceId } from './workspace.mjs';
import { credentialIdentity } from './credential.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');

/** Local P0 persistence; not the planned PostgreSQL/RLS implementation. */
export class IdentityStore {
  #db;
  #clock;
  constructor(path, clock = () => Math.floor(Date.now() / 1000)) {
    this.#clock = clock;
    this.#db = new DatabaseSync(path);
    if (path !== ':memory:') chmodSync(path, 0o600);
    if (this.#db.prepare('PRAGMA user_version').get().user_version > 5) {
      this.#db.close(); throw new Error('Unsupported identity schema');
    }
    this.#db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS users (
        subject TEXT PRIMARY KEY, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
        epoch INTEGER NOT NULL, sync_pending INTEGER NOT NULL CHECK(sync_pending IN (0,1))) STRICT;
      CREATE TABLE IF NOT EXISTS businesses (
        id TEXT NOT NULL, environment TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY(id,environment)) STRICT;
      CREATE TABLE IF NOT EXISTS grants (
        subject TEXT NOT NULL REFERENCES users(subject), business_id TEXT NOT NULL, environment TEXT NOT NULL,
        PRIMARY KEY(subject,business_id,environment), FOREIGN KEY(business_id,environment) REFERENCES businesses(id,environment)) STRICT;
      CREATE TABLE IF NOT EXISTS tickets (
        digest TEXT PRIMARY KEY, subject TEXT NOT NULL REFERENCES users(subject), session_id TEXT NOT NULL UNIQUE,
        epoch INTEGER NOT NULL, issued INTEGER NOT NULL, expires INTEGER NOT NULL, consumed INTEGER NOT NULL DEFAULT 0) STRICT;
      CREATE TABLE IF NOT EXISTS sessions (
        digest TEXT PRIMARY KEY, session_id TEXT NOT NULL UNIQUE, subject TEXT NOT NULL REFERENCES users(subject),
        epoch INTEGER NOT NULL, expires INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0) STRICT;
      CREATE TABLE IF NOT EXISTS revocation_jobs (
        subject TEXT PRIMARY KEY REFERENCES users(subject), state TEXT NOT NULL CHECK(state='pending'),
        reason TEXT NOT NULL, created INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS audit (
        sequence INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
        scopes_json TEXT NOT NULL, target TEXT) STRICT;
      CREATE TABLE IF NOT EXISTS revocation_receipts (
        command_id TEXT PRIMARY KEY, subject TEXT NOT NULL REFERENCES users(subject), revision INTEGER NOT NULL,
        operation TEXT NOT NULL, confirmed_at INTEGER NOT NULL) STRICT;`);
    if (this.#db.prepare('PRAGMA user_version').get().user_version < 2) {
      this.#transaction(() => {
        this.#db.exec(`ALTER TABLE users ADD COLUMN revocation_revision INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE revocation_jobs ADD COLUMN command_id TEXT;
          ALTER TABLE revocation_jobs ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE revocation_jobs ADD COLUMN operation TEXT NOT NULL DEFAULT 'revoke';
          ALTER TABLE revocation_jobs ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE revocation_jobs ADD COLUMN next_attempt INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE revocation_jobs ADD COLUMN last_error TEXT;`);
        // Preserve existing E004 pending revocations; a migration must not silently authorize.
        for (const job of this.#db.prepare('SELECT subject FROM revocation_jobs').all()) {
          const user = this.#db.prepare('SELECT enabled FROM users WHERE subject=?').get(job.subject);
          this.#db.prepare('UPDATE users SET revocation_revision=1 WHERE subject=?').run(job.subject);
          this.#db.prepare('UPDATE revocation_jobs SET command_id=?,revision=1,operation=? WHERE subject=?')
            .run(randomUUID(), user.enabled ? 'revoke' : 'disable', job.subject);
        }
        this.#db.exec('PRAGMA user_version=2');
      });
    }
    if (this.#db.prepare('PRAGMA user_version').get().user_version < 3) {
      try { this.#transaction(() => {
        this.#db.exec(`ALTER TABLE tickets ADD COLUMN upstream_digest TEXT;
          ALTER TABLE sessions ADD COLUMN upstream_digest TEXT;
          CREATE INDEX tickets_upstream ON tickets(upstream_digest);
          CREATE INDEX sessions_upstream ON sessions(upstream_digest);
          CREATE TABLE credential_ends (digest TEXT PRIMARY KEY, started INTEGER NOT NULL, confirmed INTEGER) STRICT;
          UPDATE tickets SET consumed=1;
          UPDATE sessions SET revoked=1;`);
        // Pre-v3 sessions have no trustworthy issuing credential. Require a new exchange, never guess a binding.
        this.#audit('local-migration', 'schema.v3.invalidate-unbound');
        this.#db.exec('PRAGMA user_version=3');
      }); } catch (error) { this.#db.close(); throw error; }
    }
    if (this.#db.prepare('PRAGMA user_version').get().user_version < 4) {
      try { this.#transaction(() => {
        this.#db.exec(`CREATE TABLE all_logout_requests (
          id TEXT PRIMARY KEY, session_digest TEXT NOT NULL, subject TEXT NOT NULL REFERENCES users(subject),
          revision INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','complete')),
          created INTEGER NOT NULL, confirmed INTEGER) STRICT;
          CREATE INDEX all_logout_subject ON all_logout_requests(subject,revision);`);
        this.#audit('local-migration', 'schema.v4.logout-all');
        this.#db.exec('PRAGMA user_version=4');
      }); } catch (error) { this.#db.close(); throw error; }
    }
    if (this.#db.prepare('PRAGMA user_version').get().user_version < 5) {
      try { this.#transaction(() => {
        this.#db.exec(`CREATE TABLE workspace_bindings (
          workspace_id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE,
          subject TEXT NOT NULL REFERENCES users(subject), business_id TEXT NOT NULL, environment TEXT NOT NULL,
          state TEXT NOT NULL CHECK(state IN ('provisioning','ready','failed','retired')),
          revision INTEGER NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
          FOREIGN KEY(business_id,environment) REFERENCES businesses(id,environment)) STRICT;
          CREATE INDEX workspace_scope ON workspace_bindings(subject,business_id,environment);`);
        this.#audit('local-migration', 'schema.v5.workspace-bindings');
        this.#db.exec('PRAGMA user_version=5');
      }); } catch (error) { this.#db.close(); throw error; }
    }
  }
  close() { this.#db.close(); }
  /** Fence an asynchronous upstream identity lookup against any intervening revocation. */
  authorizationFence() {
    const fence = this.#db.prepare('SELECT coalesce(sum(revocation_revision),0) AS fence FROM users').get().fence;
    demand(Number.isSafeInteger(fence), 503, 'authorization_revision_unavailable');
    return fence;
  }
  #transaction(fn) {
    this.#db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); this.#db.exec('COMMIT'); return value; }
    catch (error) { this.#db.exec('ROLLBACK'); throw error; }
  }
  #audit(actor, action, scopes = [], target = null) {
    this.#db.prepare('INSERT INTO audit(at,actor,action,scopes_json,target) VALUES(?,?,?,?,?)')
      .run(this.#clock(), actor, action, JSON.stringify(scopes), target);
  }
  #user(subject, forNewAuthorization = false) {
    const user = this.#db.prepare('SELECT * FROM users WHERE subject=?').get(subject);
    demand(user?.enabled === 1, 403, 'monitor_access_denied');
    demand(!forNewAuthorization || user.sync_pending === 0, 403, 'upstream_revocation_pending');
    return user;
  }
  /** Operator-only enrollment. Re-running fixtures must never re-enable/re-grant a revoked user. */
  enroll({ subjects, businesses, grants }) {
    return this.#transaction(() => {
      demand(this.#db.prepare('SELECT count(*) AS n FROM users').get().n === 0, 409, 'already_enrolled');
      for (const subject of subjects) this.#db.prepare('INSERT INTO users(subject,enabled,epoch,sync_pending) VALUES(?,1,0,0)').run(identifier(subject));
      for (const { id, environment, name } of businesses) {
        demand(typeof name === 'string' && name.length > 0 && name.length <= 128, 400, 'invalid_name');
        this.#db.prepare('INSERT INTO businesses VALUES(?,?,?)').run(identifier(id), identifier(environment), name);
      }
      for (const { subject, businessId, environment } of grants) {
        this.#db.prepare('INSERT INTO grants VALUES(?,?,?)').run(identifier(subject), identifier(businessId), identifier(environment));
      }
      this.#audit('local-operator', 'enroll');
    });
  }
  /** Called only after a fresh upstream authenticate().whoami() result. */
  issue(subject, credential, observedFence = this.authorizationFence()) {
    return this.#transaction(() => {
      demand(observedFence === this.authorizationFence(), 409, 'identity_changed_retry');
      const user = this.#user(subject, true);
      const binding = credentialIdentity(credential);
      demand(binding.subject === subject, 401, 'identity_binding_mismatch');
      demand(!this.#ended(binding.digest), 401, 'upstream_session_ended');
      const now = this.#clock();
      const claims = { iss: ISSUER, aud: AUDIENCE, sub: subject, jti: randomUUID(), sessionId: randomUUID(),
        epoch: user.epoch, iat: now, nbf: now, exp: now + TICKET_SECONDS };
      this.#db.prepare('DELETE FROM tickets WHERE expires<=?').run(now);
      this.#db.prepare('INSERT INTO tickets(digest,subject,session_id,epoch,issued,expires,upstream_digest) VALUES(?,?,?,?,?,?,?)')
        .run(digest(claims.jti), subject, claims.sessionId, user.epoch, now, claims.exp, binding.digest);
      this.#audit(subject, 'ticket.issue');
      return claims;
    });
  }
  /** Signature verification precedes this atomic one-use exchange. No client roles are accepted. */
  redeem(claims) {
    validateClaims(claims, this.#clock());
    return this.#transaction(() => {
      const user = this.#user(claims.sub, true);
      const ticket = this.#db.prepare('SELECT * FROM tickets WHERE digest=?').get(digest(claims.jti));
      demand(ticket && ticket.consumed === 0 && ticket.subject === claims.sub &&
        ticket.upstream_digest && !this.#ended(ticket.upstream_digest) &&
        ticket.session_id === claims.sessionId && ticket.epoch === user.epoch && claims.epoch === user.epoch &&
        ticket.issued === claims.iat && ticket.expires === claims.exp && ticket.expires > this.#clock(), 401, 'invalid_ticket');
      const token = randomBytes(32).toString('base64url');
      const expires = this.#clock() + SESSION_SECONDS;
      this.#db.prepare('UPDATE tickets SET consumed=1 WHERE digest=?').run(digest(claims.jti));
      this.#db.prepare('INSERT INTO sessions(digest,session_id,subject,epoch,expires,upstream_digest) VALUES(?,?,?,?,?,?)')
        .run(digest(token), claims.sessionId, claims.sub, user.epoch, expires, ticket.upstream_digest);
      this.#audit(claims.sub, 'session.create');
      return { token, expiresAt: expires };
    });
  }
  #ended(upstreamDigest) {
    return this.#db.prepare('SELECT confirmed FROM credential_ends WHERE digest=?').get(upstreamDigest);
  }
  /** Persist denial before the asynchronous upstream call; in-flight issuance/redeeming cannot escape it. */
  beginCredentialLogout(credential) {
    const binding = credentialIdentity(credential);
    return this.#transaction(() => {
      const previous = this.#ended(binding.digest);
      if (previous) return { confirmed: previous.confirmed !== null };
      this.#db.prepare('INSERT INTO credential_ends(digest,started) VALUES(?,?)').run(binding.digest, this.#clock());
      this.#db.prepare('UPDATE tickets SET consumed=1 WHERE upstream_digest=?').run(binding.digest);
      this.#db.prepare('UPDATE sessions SET revoked=1 WHERE upstream_digest=?').run(binding.digest);
      // The caller proves possession of a credential, not a fresh account identity. Do not misattribute an audit actor.
      this.#audit('credential-holder', 'credential.logout.begin', [], binding.digest);
      return { confirmed: false };
    });
  }
  /** Private orchestration calls this only after the fixed upstream endpoint confirms 204. */
  confirmCredentialLogout(credential) {
    const binding = credentialIdentity(credential);
    return this.#transaction(() => {
      const previous = this.#ended(binding.digest);
      demand(previous, 409, 'logout_not_started');
      if (previous.confirmed !== null) return;
      this.#audit('credential-holder', 'credential.logout.confirm', [], binding.digest);
      this.#db.prepare('UPDATE credential_ends SET confirmed=? WHERE digest=?').run(this.#clock(), binding.digest);
    });
  }
  #session(token) {
    demand(typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token), 401, 'invalid_session');
    const session = this.#db.prepare(`SELECT s.*, u.enabled, u.epoch AS current_epoch, u.revocation_revision FROM sessions s
      JOIN users u ON u.subject=s.subject WHERE s.digest=?`).get(digest(token));
    demand(session && session.upstream_digest && !this.#ended(session.upstream_digest) &&
      session.revoked === 0 && session.enabled === 1 && session.epoch === session.current_epoch &&
      session.expires > this.#clock(), 401, 'invalid_session');
    return session;
  }
  /** Browser display identity is derived from the authenticated session, never from local storage. */
  describeSession(token) {
    return this.#transaction(() => {
      const session = this.#session(token);
      this.#audit(session.subject, 'session.read');
      return { subject: session.subject, expiresAt: session.expires, sessionRef: session.session_id };
    });
  }
  /** Recheck session AND current grants in the same transaction for every read, even empty reads. */
  readBusinesses(token, scope) {
    if (scope) { identifier(scope.businessId); identifier(scope.environment); }
    const result = this.#transaction(() => {
      const session = this.#session(token);
      const bindings = scope ? [session.subject, scope.businessId, scope.environment] : [session.subject];
      const rows = this.#db.prepare(`SELECT b.id,b.environment,b.name FROM businesses b
        JOIN grants g ON g.business_id=b.id AND g.environment=b.environment WHERE g.subject=?
        ${scope ? 'AND b.id=? AND b.environment=?' : ''} ORDER BY b.id,b.environment`).all(...bindings);
      const denied = !!scope && rows.length === 0;
      this.#audit(session.subject, denied ? 'business.read.denied' : 'business.read',
        scope ? [scope] : rows.map(row => ({ businessId: row.id, environment: row.environment })));
      return { denied, rows };
    });
    demand(!result.denied, 404, 'business_not_found');
    return scope ? result.rows[0] : result.rows;
  }
  /** Independent monitor authorization: no Workspace binding or upstream availability requirement. */
  #businessMonitoringRead(token, scope, action, read) {
    demand(scope && Object.keys(scope).length === 2 && Object.hasOwn(scope,'businessId') && Object.hasOwn(scope,'environment'),400,'invalid_monitor_scope');
    identifier(scope.businessId); identifier(scope.environment);
    const result = this.#transaction(() => {
      const session = this.#session(token);
      const business = this.#db.prepare(`SELECT b.id,b.environment,b.name FROM businesses b
        JOIN grants g ON g.business_id=b.id AND g.environment=b.environment
        WHERE g.subject=? AND b.id=? AND b.environment=?`).get(session.subject,scope.businessId,scope.environment);
      try {
        demand(business,404,'business_not_found');
        const value = read(session,business);
        this.#audit(session.subject,action,[{businessId:business.id,environment:business.environment}]);
        return {value};
      } catch(error) {
        // No name, evidence, credentials or query contents in denied-read audit.
        this.#audit(session.subject,'monitoring.business.denied',[scope]);
        return {error};
      }
    });
    if(result.error) throw result.error;
    return result.value;
  }
  beginBusinessMonitoringRead(token,scope) {
    return this.#businessMonitoringRead(token,scope,'monitoring.business.begin',(session,business) => ({
      business:{...business},sessionRef:session.session_id,subject:session.subject,revision:session.revocation_revision
    }));
  }
  finishBusinessMonitoringRead(token,fence) {
    return this.#businessMonitoringRead(token,{businessId:fence.business.id,environment:fence.business.environment},'monitoring.business.read',(session,business) => {
      demand(session.session_id === fence.sessionRef && session.subject === fence.subject &&
        session.revocation_revision === fence.revision,409,'authorization_changed');
      return {...business};
    });
  }
  #binding(id) { return this.#db.prepare('SELECT * FROM workspace_bindings WHERE workspace_id=?').get(workspaceId(id)); }
  #bindingGrant(binding) {
    this.#user(binding.subject, true);
    demand(this.#db.prepare('SELECT 1 FROM grants WHERE subject=? AND business_id=? AND environment=?')
      .get(binding.subject, binding.business_id, binding.environment), 404, 'workspace_not_available');
  }
  #bindingScope(binding) { return [{ businessId: binding.business_id, environment: binding.environment }]; }
  /** Scope is immutable, including after retirement. Retries use the original request ID. */
  beginWorkspaceBinding(spec) {
    bindingSpec(spec);
    return this.#transaction(() => {
      let row = this.#binding(spec.workspaceId);
      if (row) demand(row.request_id === spec.requestId && row.subject === spec.subject &&
        row.business_id === spec.businessId && row.environment === spec.environment && row.state !== 'retired', 409, 'binding_conflict');
      this.#bindingGrant(row ?? { subject: spec.subject, business_id: spec.businessId, environment: spec.environment });
      if (row?.state === 'ready' || row?.state === 'provisioning') return { ...row, authorizationFence:this.authorizationFence() };
      if (row) this.#db.prepare("UPDATE workspace_bindings SET state='provisioning',revision=revision+1,updated=? WHERE workspace_id=?")
        .run(this.#clock(), spec.workspaceId);
      else this.#db.prepare("INSERT INTO workspace_bindings VALUES(?,?,?,?,?,'provisioning',1,?,?)")
        .run(spec.workspaceId,spec.requestId,spec.subject,spec.businessId,spec.environment,this.#clock(),this.#clock());
      row = this.#binding(spec.workspaceId);
      this.#audit('local-operator','workspace.binding.begin',this.#bindingScope(row),spec.workspaceId);
      return { ...row, authorizationFence:this.authorizationFence() };
    });
  }
  #sameBinding(row, fence) {
    return row && row.request_id === fence.request_id && row.revision === fence.revision && row.subject === fence.subject &&
      row.business_id === fence.business_id && row.environment === fence.environment;
  }
  #workspaceProof(proof, row) {
    demand(proof?.subject === row.subject && proof.workspaceId === row.workspace_id &&
      typeof proof.title === 'string' && proof.title.length <= 256, 503, 'workspace_proof_invalid');
  }
  /** Only the fixed upstream verifier supplies this proof, never request JSON. */
  finishWorkspaceBinding(job, proof, credential) {
    return this.#transaction(() => {
      const row = this.#binding(job.workspace_id);
      demand(this.#sameBinding(row,job) && ['provisioning','ready'].includes(row.state),409,'binding_changed');
      this.#bindingGrant(row); this.#workspaceProof(proof,row);
      const source = credentialIdentity(credential);
      demand(source.subject === row.subject && !this.#ended(source.digest),401,'upstream_session_ended');
      demand(job.authorizationFence === this.authorizationFence(),409,'binding_changed');
      if (row.state === 'ready') return;
      this.#audit('local-operator','workspace.binding.ready',this.#bindingScope(row),row.workspace_id);
      this.#db.prepare("UPDATE workspace_bindings SET state='ready',updated=? WHERE workspace_id=?").run(this.#clock(),row.workspace_id);
    });
  }
  failWorkspaceBinding(job) {
    return this.#transaction(() => {
      const row = this.#binding(job.workspace_id);
      if (!this.#sameBinding(row,job) || row.state !== 'provisioning') return;
      this.#audit('local-operator','workspace.binding.failed',this.#bindingScope(row),row.workspace_id);
      this.#db.prepare("UPDATE workspace_bindings SET state='failed',updated=? WHERE workspace_id=?").run(this.#clock(),row.workspace_id);
    });
  }
  /** Local operator only; retain the scope tombstone so an old ID can never move between businesses. */
  retireWorkspace(id) {
    return this.#transaction(() => {
      const row = this.#binding(id); demand(row,404,'workspace_not_available');
      if (row.state === 'retired') return;
      this.#audit('local-operator','workspace.binding.retire',this.#bindingScope(row),id);
      this.#db.prepare("UPDATE workspace_bindings SET state='retired',revision=revision+1,updated=? WHERE workspace_id=?").run(this.#clock(),id);
    });
  }
  /** Configured locators only, not cached Workspace metadata or evidence of current upstream access. */
  listWorkspaces(token) {
    return this.#transaction(() => {
      const session = this.#session(token);
      const rows = this.#db.prepare(`SELECT w.workspace_id AS workspaceId,w.business_id AS businessId,w.environment FROM workspace_bindings w
        JOIN grants g ON g.subject=w.subject AND g.business_id=w.business_id AND g.environment=w.environment
        WHERE w.subject=? AND w.state='ready' ORDER BY w.workspace_id LIMIT 100`).all(session.subject);
      this.#audit(session.subject,'workspace.list',rows.map(row => ({businessId:row.businessId,environment:row.environment})));
      return rows;
    });
  }
  #workspaceAccess(token, id, credential) {
    const session = this.#session(token), row = this.#binding(id), source = credentialIdentity(credential);
    demand(source.digest === session.upstream_digest && source.subject === session.subject,401,'workspace_credential_mismatch');
    demand(row?.state === 'ready' && row.subject === session.subject,404,'workspace_not_available');
    this.#bindingGrant(row);
    return { session, row };
  }
  #workspaceRead(token, id, credential, action, read) {
    workspaceId(id);
    const result = this.#transaction(() => {
      const session = this.#session(token);
      try {
        const access = this.#workspaceAccess(token,id,credential);
        const value = read(access);
        this.#audit(session.subject,action,this.#bindingScope(access.row),id);
        return { value };
      } catch (error) {
        const binding = this.#binding(id);
        this.#audit(session.subject,'workspace.read.denied',binding?.subject === session.subject ? this.#bindingScope(binding) : [],id);
        return { error };
      }
    });
    if (result.error) throw result.error;
    return result.value;
  }
  beginWorkspaceRead(token, id, credential) {
    return this.#workspaceRead(token,id,credential,'workspace.read.begin',({session,row}) => ({...row,sessionRef:session.session_id}));
  }
  finishWorkspaceRead(token, id, credential, fence, proof) {
    return this.#workspaceRead(token,id,credential,'workspace.read',({session,row}) => {
      demand(this.#sameBinding(row,fence) && session.session_id === fence.sessionRef,409,'binding_changed');
      this.#workspaceProof(proof,row);
      const business = this.#db.prepare('SELECT id,environment,name FROM businesses WHERE id=? AND environment=?').get(row.business_id,row.environment);
      return {workspace:{id:row.workspace_id,title:proof.title},business};
    });
  }
  finishMonitoringRead(token,id,credential,fence,proof) {
    return this.#workspaceRead(token,id,credential,'monitoring.read',({session,row}) => {
      demand(this.#sameBinding(row,fence) && session.session_id === fence.sessionRef,409,'binding_changed');
      this.#workspaceProof(proof,row);
    });
  }
  logout(token) {
    return this.#transaction(() => {
      const session = this.#session(token);
      this.#db.prepare('UPDATE sessions SET revoked=1 WHERE digest=?').run(digest(token));
      this.#audit(session.subject, 'session.logout');
    });
  }
  #logoutRequest(token, id) {
    demand(typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token), 401, 'invalid_session');
    logoutRequestId(id);
    const request = this.#db.prepare('SELECT * FROM all_logout_requests WHERE id=?').get(id);
    demand(!request || request.session_digest === digest(token), 401, 'invalid_logout_receipt');
    return request;
  }
  /** The authenticated monitor session chooses its own subject; no client-supplied username or role. */
  logoutAll(token, id, expectedSessionRef) {
    return this.#transaction(() => {
      logoutRequestId(expectedSessionRef);
      const previous = this.#logoutRequest(token, id);
      if (previous) return { status: previous.state };
      const session = this.#session(token);
      demand(session.session_id === expectedSessionRef, 401, 'session_changed');
      this.#db.prepare('UPDATE users SET epoch=epoch+1,sync_pending=1 WHERE subject=?').run(session.subject);
      this.#db.prepare('UPDATE sessions SET revoked=1 WHERE subject=?').run(session.subject);
      this.#db.prepare('UPDATE tickets SET consumed=1 WHERE subject=?').run(session.subject);
      const revision = this.#queueRevocation(session.subject, 'user_logout_all');
      this.#db.prepare("INSERT INTO all_logout_requests(id,session_digest,subject,revision,state,created) VALUES(?,?,?,?,'pending',?)")
        .run(id, digest(token), session.subject, revision, this.#clock());
      this.#audit(session.subject, 'logout.all.request', [], id);
      return { status: 'pending' };
    });
  }
  /** A retired session proves only its exact prior operation; it cannot initiate another account-wide action. */
  logoutAllStatus(token, id) {
    return this.#transaction(() => {
      const request = this.#logoutRequest(token, id);
      demand(request, 401, 'invalid_logout_receipt');
      this.#audit(request.subject, 'logout.all.status', [], id);
      return { status: request.state };
    });
  }
  #queueRevocation(subject, reason) {
    this.#db.prepare('UPDATE users SET revocation_revision=revocation_revision+1 WHERE subject=?').run(subject);
    const user = this.#db.prepare('SELECT enabled,revocation_revision FROM users WHERE subject=?').get(subject);
    this.#db.prepare(`INSERT INTO revocation_jobs(subject,state,reason,created,command_id,revision,operation,next_attempt)
      VALUES(?,'pending',?,?,?,?,?,?) ON CONFLICT(subject) DO UPDATE SET reason=excluded.reason,created=excluded.created,
      command_id=excluded.command_id,revision=excluded.revision,operation=excluded.operation,
      attempts=0,next_attempt=excluded.next_attempt,last_error=NULL`)
      .run(subject, reason, this.#clock(), randomUUID(), user.revocation_revision,
        user.enabled ? 'revoke' : 'disable', this.#clock());
    return user.revocation_revision;
  }
  /** Local operator control, never an Agent capability or a public HTTP mutation. */
  revoke(subject, scope) {
    identifier(subject);
    if (scope) { identifier(scope.businessId); identifier(scope.environment); }
    return this.#transaction(() => {
      demand(this.#db.prepare('SELECT subject FROM users WHERE subject=?').get(subject), 404, 'user_not_found');
      if (scope) {
        this.#db.prepare('DELETE FROM grants WHERE subject=? AND business_id=? AND environment=?')
          .run(subject, scope.businessId, scope.environment);
        this.#db.prepare('UPDATE users SET sync_pending=1 WHERE subject=?').run(subject);
      } else {
        this.#db.prepare('UPDATE users SET enabled=0, epoch=epoch+1, sync_pending=1 WHERE subject=?').run(subject);
        this.#db.prepare('UPDATE sessions SET revoked=1 WHERE subject=?').run(subject);
      }
      this.#db.prepare('UPDATE tickets SET consumed=1 WHERE subject=?').run(subject);
      this.#queueRevocation(subject, scope ? 'grant_revoked' : 'user_disabled');
      this.#audit('local-operator', scope ? 'grant.revoke' : 'user.disable', scope ? [scope] : [], subject);
      return { monitoring: 'applied', upstream: 'pending' };
    });
  }
  /** Bounded due work; duplicate consumers are safe because upstream applies command IDs once. */
  pendingRevocations() {
    return this.#db.prepare(`SELECT subject,command_id AS commandId,revision,operation,attempts FROM revocation_jobs
      WHERE next_attempt<=? ORDER BY created,subject LIMIT 16`).all(this.#clock()).map(row => ({ ...row }));
  }
  /** Only a cryptographically verified matching receipt may clear the current pending revision. */
  confirmRevocation(job, receipt) {
    demand(receipt?.sub === job.subject && receipt.jti === job.commandId && receipt.revision === job.revision &&
      receipt.operation === job.operation && receipt.status === 'applied', 409, 'receipt_mismatch');
    return this.#transaction(() => {
      const current = this.#db.prepare('SELECT command_id FROM revocation_jobs WHERE subject=?').get(job.subject);
      if (current?.command_id !== job.commandId) return false;
      this.#audit('revocation-sync', 'revocation.confirm', [], job.subject);
      this.#db.prepare('INSERT INTO revocation_receipts VALUES(?,?,?,?,?)')
        .run(job.commandId, job.subject, job.revision, job.operation, this.#clock());
      this.#db.prepare('DELETE FROM revocation_jobs WHERE subject=? AND command_id=?').run(job.subject, job.commandId);
      this.#db.prepare('UPDATE users SET sync_pending=0 WHERE subject=? AND revocation_revision=?').run(job.subject, job.revision);
      // A newer, coalesced operator revocation also proves older logout requests have been applied.
      for (const request of this.#db.prepare("SELECT id FROM all_logout_requests WHERE subject=? AND revision<=? AND state='pending'").all(job.subject, job.revision)) {
        this.#audit(job.subject, 'logout.all.confirm', [], request.id);
        this.#db.prepare("UPDATE all_logout_requests SET state='complete',confirmed=? WHERE id=?").run(this.#clock(), request.id);
      }
      return true;
    });
  }
  /** Failure details are fixed codes; secrets and network error bodies never enter the outbox. */
  retryRevocation(job, code) {
    demand(['upstream_unavailable', 'upstream_refused', 'receipt_invalid', 'monitor_write_failed'].includes(code), 400, 'invalid_failure_code');
    return this.#transaction(() => {
      const current = this.#db.prepare('SELECT command_id,attempts FROM revocation_jobs WHERE subject=?').get(job.subject);
      if (current?.command_id !== job.commandId) return false;
      const seconds = Math.min(300, 5 * 2 ** Math.min(current.attempts, 6));
      this.#db.prepare('UPDATE revocation_jobs SET attempts=attempts+1,next_attempt=?,last_error=? WHERE subject=?')
        .run(this.#clock() + seconds, code, job.subject);
      this.#audit('revocation-sync', 'revocation.retry', [], job.subject);
      return true;
    });
  }
}
