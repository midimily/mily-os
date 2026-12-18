// E029 operator staging. Only accept a closed, detached pair of databases.
// The platform HTTP server, collector and Agent have no import of this module.
import {createHash, randomBytes} from 'node:crypto';
import {constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve, dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {HostReceiver} from '../../../p0/collector/receiver.mjs';
import {validatePlan} from '../../../p0/collector/application-protocol.mjs';
import {applicationConfig} from '../../../p0/collector/application-sample.mjs';
import {IdentityStore} from '../../../p0/identity/store.mjs';
import {write} from '../../../p0/alpha/lifecycle.mjs';
import {directory, regular, demand, hash, read} from '../../../p0/alpha/release.mjs';
import {fileURLToPath} from 'node:url';

const {product, target, candidate} = read(fileURLToPath(new URL('../../../config/products/vite-ai.plan.json', import.meta.url)));
const {businessId, name} = product;
const {environment} = target;
const scope = {businessId, environment};
const id = 'vite-ai-production-a';
const {serviceUnit, healthProfile, taskKey} = applicationConfig(candidate.application);
demand(businessId === 'vite-ai' && environment === 'production' && name === '微搭AI' &&
  candidate.application.baseUrl === 'http://127.0.0.1:3002' && candidate.application.summaryFile === null &&
  serviceUnit === 'viteai-product.service' && healthProfile === 'product-v1' && taskKey === 'approval-notice',
  'Unexpected product profile');
const plan = validatePlan({serviceUnit, healthProfile, taskKey, ...candidate.policy});
const installation = {id, ...scope, ttlMs:candidate.host.ttlMs};
export const collector = Object.freeze({
  endpoint:'https://mily.midimily.com:8447/collector/v1/host',
  credentialFile:'/srv/mily-collector-e029/private/installation-token.txt', caFile:null,
  stateDirectory:'/srv/mily-collector-e029/private/current/data', intervalMs:candidate.intervalMs,
  application:Object.freeze(candidate.application),
});
const databases = ['identity.sqlite', 'receiver.sqlite'];
const digest = value => createHash('sha256').update(value).digest('hex');

function fingerprint(source, subject, operation) {
  directory(source);
  const owner = lstatSync(source);
  demand(owner.uid === process.getuid() && !(owner.mode & 0o077), 'Private source directory required');
  demand(readdirSync(source).sort().join() === databases.join(), 'Expected detached databases without journals');
  const files = databases.map(file => {
    const path = regular(resolve(source, file));
    const st = lstatSync(path);
    demand(st.nlink === 1 && st.uid === owner.uid && !(st.mode & 0o077), 'Private database required');
    return hash(path);
  });
  return digest(JSON.stringify({operation, subject, name, installation, plan, collector, files}));
}

function openDatabase(directory, file, version, queryOnly, fn) {
  // Only the disposable copy enters SQLite. Allow normal WAL cleanup on close,
  // while SQLite rejects SQL writes during inspection.
  const db = new DatabaseSync(regular(resolve(directory,file)));
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON');
    if (queryOnly) db.exec('PRAGMA query_only=ON');
    demand(db.prepare('PRAGMA user_version').get().user_version === version &&
      db.prepare('PRAGMA quick_check').get().quick_check === 'ok' &&
      !db.prepare('PRAGMA foreign_key_check').get(), 'Invalid product database');
    return fn(db);
  } finally { db.close(); }
}

function inspect(dir, subject, operation) {
  const identity = openDatabase(dir, databases[0], 5, true, db => {
    const user = db.prepare('SELECT enabled,sync_pending FROM users WHERE subject=?').get(subject);
    demand(user?.enabled === 1 && user.sync_pending === 0 &&
      !db.prepare('SELECT 1 FROM revocation_jobs WHERE subject=?').get(subject), 'Account unavailable or revocation pending');
    const business = db.prepare('SELECT name FROM businesses WHERE id=? AND environment=?').get(businessId,environment);
    demand(!business || business.name === name, 'Production business conflict');
    const grant = db.prepare('SELECT 1 FROM grants WHERE subject=? AND business_id=? AND environment=?')
      .get(subject,businessId,environment);
    return {exists:!!business, granted:!!grant};
  });
  const installed = openDatabase(dir, databases[1], 2, true, db => {
    const rows = db.prepare('SELECT id,business,environment,enabled,ttl FROM installations WHERE id=? OR (business=? AND environment=?)')
      .all(id,businessId,environment);
    if (!rows.length) {
      demand(db.prepare('SELECT count(*) AS n FROM installations').get().n < 100, 'Installation limit');
      return false;
    }
    const [row] = rows;
    demand(rows.length === 1 && row.id === id && row.business === businessId && row.environment === environment &&
      row.ttl === installation.ttlMs && row.enabled === 1, 'Installation conflict or revoked');
    const saved = db.prepare('SELECT body FROM application_plans WHERE installation=?').get(id);
    demand(saved && JSON.stringify(validatePlan(JSON.parse(saved.body))) === JSON.stringify(plan), 'Application plan conflict');
    return true;
  });
  if (!identity.exists && !installed && operation === 'enroll') return ['register','grant','install','configure'];
  // A retry must not re-grant a missing permission or silently replace an existing credential.
  demand(identity.exists && identity.granted && installed, 'Incomplete or unauthorized production binding');
  return operation === 'enroll' ? [] : [operation];
}

function auditAndEnroll(dir, subject, changes) {
  openDatabase(dir, databases[0], 5, false, db => {
    db.exec('BEGIN IMMEDIATE');
    try {
      if (changes.includes('register')) {
        db.prepare('INSERT INTO businesses(id,environment,name) VALUES(?,?,?)').run(businessId,environment,name);
        db.prepare('INSERT INTO grants(subject,business_id,environment) VALUES(?,?,?)').run(subject,businessId,environment);
      }
      const audit = db.prepare('INSERT INTO audit(at,actor,action,scopes_json,target) VALUES(?,?,?,?,?)');
      for (const change of changes) {
        const row = audit.run(Math.floor(Date.now()/1000), 'local-operator', 'product.' + change,
          JSON.stringify([scope]), change === 'grant' ? subject : id);
        demand(row.changes === 1, 'Missing audit record');
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  });
}

function changeCopy(dir, operation, subject, changes) {
  if (operation === 'withdraw') {
    // Apply both changes only inside the unpublished copy, preserving newer audit and samples.
    changeCopy(dir,'revoke-collector',subject,['revoke-collector']);
    changeCopy(dir,'revoke-view',subject,['revoke-view']);
    return;
  }
  if (operation === 'revoke-view') {
    const previous = openDatabase(dir, databases[0], 5, true, db =>
      db.prepare('SELECT coalesce(max(sequence),0) AS n FROM audit').get().n);
    const store = new IdentityStore(resolve(dir, databases[0]));
    try { store.revoke(subject,scope); } finally { store.close(); }
    openDatabase(dir, databases[0], 5, true, db => {
      demand(!db.prepare('SELECT 1 FROM grants WHERE subject=? AND business_id=? AND environment=?')
        .get(subject,businessId,environment) &&
        db.prepare("SELECT 1 FROM audit WHERE sequence>? AND target=? AND action='grant.revoke' AND scopes_json=?")
          .get(previous,subject,JSON.stringify([scope])), 'View revocation not confirmed');
    });
    return;
  }
  auditAndEnroll(dir, subject, changes);
  let token;
  if (operation === 'rotate') {
    token = 'mi_' + randomBytes(32).toString('base64url');
    openDatabase(dir, databases[1], 2, false, db => {
      const updated = db.prepare('UPDATE installations SET token_hash=? WHERE id=? AND business=? AND environment=? AND enabled=1')
        .run(digest(token),id,businessId,environment);
      demand(updated.changes === 1, 'Installation changed');
    });
  } else {
    const receiver = new HostReceiver(resolve(dir, databases[1]));
    try {
      if (operation === 'revoke-collector') receiver.revoke(id);
      else {
        token = receiver.provision(installation);
        receiver.configureApplication(id, plan);
      }
    } finally { receiver.close(); }
  }
  if (operation === 'revoke-collector') {
    openDatabase(dir, databases[1], 2, true, db => {
      demand(db.prepare('SELECT 1 FROM installations WHERE id=? AND enabled=0').get(id), 'Collector revocation not confirmed');
    });
  } else {
    demand(inspect(dir,subject,'enroll').length === 0, 'Incomplete production binding');
    const receiver = new HostReceiver(resolve(dir,databases[1]));
    try { receiver.authenticate(token); } finally { receiver.close(); }
  }
  return token;
}

// Use a fresh private directory. Source files never enter SQLite, even for a preview.
export function prepareProduct({source, subject, operation, expected, destination}) {
  demand(typeof subject === 'string' && /^[a-z][a-z0-9_]{0,127}$/.test(subject), 'Explicit account required');
  demand(['enroll','rotate','revoke-view','revoke-collector','withdraw'].includes(operation), 'Unknown operator action');
  const staging = destination !== undefined;
  demand(staging === (expected !== undefined), 'Preview required');
  const revision = fingerprint(source,subject,operation);
  if (staging) {
    demand(expected === revision, 'Preview changed');
    directory(dirname(destination));
    demand(destination === resolve(destination) && destination !== source && !destination.startsWith(source+'/'),
      'Separate destination required');
  }
  const temp = mkdtempSync(resolve(realpathSync(tmpdir()),'mily-e029-'));
  let created = false;
  try {
    const copy = (src,dst) => {
      for (const file of databases) copyFileSync(resolve(src,file),resolve(dst,file),constants.COPYFILE_EXCL);
    };
    copy(source,temp);
    demand(fingerprint(temp,subject,operation) === revision, 'Source changed');
    const changes = inspect(temp,subject,operation);
    const result = {scope, operation, changes, revision, staged:false, activated:false, productionHealth:'unknown'};
    if (!staging || !changes.length) return result;
    const token = changeCopy(temp,operation,subject,changes);
    demand(fingerprint(source,subject,operation) === revision, 'Source changed');
    const outputRevision = fingerprint(temp,subject,operation);
    mkdirSync(destination,{mode:0o700});
    created = true;
    const b = resolve(destination,'B');
    mkdirSync(b,{mode:0o700});
    copy(temp,b);
    demand(fingerprint(b,subject,operation) === outputRevision, 'Candidate copy changed');
    if (token) {
      const a = resolve(destination,'A');
      mkdirSync(a,{mode:0o700});
      write(resolve(a,'collector.json'),collector);
      write(resolve(a,'installation-token.txt'),token);
      write(resolve(destination,'receiver-plan.json'),{installationId:id,plan});
    }
    const report = {...result,staged:true,outputRevision};
    write(resolve(destination,'staged.json'),report);
    return report;
  } catch (error) {
    if (created) rmSync(destination,{recursive:true,force:true});
    throw error;
  } finally { rmSync(temp,{recursive:true,force:true}); }
}
