// E033 stores the latest evidence per approved series, not a time series archive.
// PlatformRegistry authorizes and selects the active binding in the same SQLite transaction.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {validateManifest} from '../../tools/monitoring-kit/contract.mjs';
import {seriesKey, validateBatch} from '../../tools/monitoring-kit/batch.mjs';

const maxSkew = 5000;
const sha = data => createHash('sha256').update(data).digest('hex');
const canonical = value => JSON.stringify(value, (_, item) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(k => [k,item[k]])) : item);
const lifetime = (binding, definition) => Math.max(binding.ttlMs, definition.interval_seconds * 3000);
const scopeKey = b => JSON.stringify([b.businessId,b.environment,b.installationId]);
const clock = n => Number.isSafeInteger(n) && n >= 0 && n <= 8640000000000000;

function checkBinding(b) {
  validateManifest(b.manifest);
  if (b.businessId !== b.manifest.project_key ||
      ![b.environment,b.installationId].every(n=>typeof n==='string' && /^[a-z][a-z0-9_-]{0,63}$/.test(n)) ||
      typeof b.planRevision !== 'string' || !/^[a-f0-9]{64}$/.test(b.planRevision) ||
      !Number.isSafeInteger(b.ttlMs) || b.ttlMs<1000 || b.ttlMs>86400000) throw Error('invalid_binding');
  let count=0;
  for (const d of b.manifest.definitions) {
    count += Object.values(d.dimensions).reduce((n, values)=>n*values.length,1);
    if (count>256) throw Error('series_capacity');
  }
}

function combinations(definition) {
  let result=[{}];
  for (const [key,values] of Object.entries(definition.dimensions)) {
    result=result.flatMap(labels=>values.map(value=>({...labels,[key]:value})));
  }
  return result;
}

function project(def, dimensions, row, now) {
  const check={
    definitionId:def.id, definitionVersion:def.version, resourceKey:def.resource,
    template:def.template, dimensions, quality:'missing',
    observedAt:null, receivedAt:null, expiresAt:null, evidenceId:null, value:null
  };
  if (!row) return check;

  const s=JSON.parse(row.sample);
  check.observedAt=s.observed_at;
  check.receivedAt=row.received;
  check.evidenceId=row.evidence;
  // Keep a producer clock error invalid forever even if the receiver later catches up.
  if (row.skew || row.received>now+maxSkew) return {...check,quality:'clock_skew'};
  check.expiresAt=Math.min(row.watermark,row.received)+row.ttl;
  if (now>=check.expiresAt) return {...check,quality:'expired'};

  if (def.template==='ratio.v1') {
    const total=def.denominator.reduce((n,key)=>n+s.counts[key],0);
    if (!total) return {...check,quality:'no_samples'};
    const {unknown,failed}=s.counts;
    return {...check,quality:unknown ? 'partial' : 'fresh',
      value:{ratio:s.counts[def.numerator]/total,total,unknown,failed,
        windowStart:s.window_start,windowEnd:s.window_end}};
  }

  // Reading an old heartbeat or last success again must not renew its own deadline.
  const current = time => {
    if (time===null || time+row.ttl<=now) return null;
    check.expiresAt=Math.min(check.expiresAt,time+row.ttl);
    return time;
  };
  const value={lastHeartbeatAt:current(s.last_heartbeat_at),lastSuccessAt:current(s.last_success_at),
    backlog:s.backlog,oldestPendingAgeSeconds:s.oldest_pending_age_seconds};
  if (Object.values(value).every(v=>v===null)) return check;
  return {...check,quality:Object.values(value).includes(null)?'partial':'fresh',value};
}

export class MetricStore {
  #db;
  constructor(db) {
    this.#db=db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS e033_receipts(
        scope TEXT NOT NULL, plan TEXT NOT NULL, stream TEXT NOT NULL,
        seq INTEGER NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(scope,plan,stream,seq)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS e033_latest(
        scope TEXT NOT NULL, plan TEXT NOT NULL, series TEXT NOT NULL, definition TEXT NOT NULL,
        watermark INTEGER NOT NULL, received INTEGER NOT NULL, ttl INTEGER NOT NULL,
        skew INTEGER NOT NULL, evidence TEXT NOT NULL, sample TEXT NOT NULL,
        PRIMARY KEY(scope,plan,series)
      ) STRICT;
    `);
  }

  // Never commit the caller's authorization fence. Only the outer commit publishes an ACK.
  #atomic(fn) {
    this.#db.exec('SAVEPOINT e033_metrics');
    try {
      const result=fn();
      this.#db.exec('RELEASE e033_metrics');
      return result;
    } catch(error) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK TO e033_metrics; RELEASE e033_metrics');
      throw error;
    }
  }

  accept(binding,batch,now,updated) {
    if (!clock(now)) throw Error('invalid_clock');
    checkBinding(binding);
    validateBatch(binding.manifest,binding.planRevision,batch);
    const {plan_revision,stream_id,sequence}=batch;
    const receipt={plan_revision,stream_id,sequence};
    const scope=scopeKey(binding), stream=[scope,plan_revision,stream_id];
    const digest=sha(canonical(batch));
    const db=this.#db;
    return this.#atomic(()=>{
      const prior=db.prepare('SELECT digest FROM e033_receipts WHERE scope=? AND plan=? AND stream=? AND seq=?')
        .get(...stream,sequence);
      if (prior) {
        if (prior.digest!==digest) throw Error('batch_conflict');
        return {...receipt,status:'duplicate'};
      }
      const last=db.prepare('SELECT MAX(seq) AS seq FROM e033_receipts WHERE scope=? AND plan=? AND stream=?')
        .get(...stream).seq;
      if (last!==null && sequence<=last) throw Error('sequence_too_old');
      if (last===null && db.prepare('SELECT COUNT(DISTINCT stream) AS n FROM e033_receipts WHERE scope=? AND plan=?')
        .get(scope,plan_revision).n>=4) throw Error('stream_capacity');

      const definitions=new Map(binding.manifest.definitions.map(d=>[d.id,d]));
      for (const event of batch.events) {
        const ttl=lifetime(binding,definitions.get(event.definition_id));
        if(this.#update(scope,receipt,event,ttl,now))updated?.push(event);
      }
      db.prepare('INSERT INTO e033_receipts VALUES(?,?,?,?,?)').run(...stream,sequence,digest);
      // Retain the head (the durable high-water mark) even after older receipts roll off.
      db.prepare(`DELETE FROM e033_receipts WHERE scope=? AND plan=? AND stream=? AND seq<=(
        SELECT seq FROM e033_receipts WHERE scope=? AND plan=? AND stream=? ORDER BY seq DESC LIMIT 1 OFFSET 64
      )`).run(...stream,...stream);
      return {...receipt,status:'stored'};
    });
  }

  #update(scope,receipt,event,ttl,now) {
    const {plan_revision:plan,stream_id,sequence}=receipt;
    const series=seriesKey(event), s=event.sample;
    const prior=this.#db.prepare('SELECT watermark,received,ttl,skew,sample FROM e033_latest WHERE scope=? AND plan=? AND series=?')
      .get(scope,plan,series);
    const skew=s.observed_at>now+maxSkew || s.last_heartbeat_at>now+maxSkew || s.last_success_at>now+maxSkew;
    const stamp=s.window_end ?? s.observed_at;
    const sample=canonical(s);
    // A future timestamp can invalidate this reading, but cannot move the trusted watermark.
    const watermark=skew ? (prior?.watermark ?? -1) : stamp;
    if (prior && stamp<prior.watermark) return;
    if (prior && !skew) {
      if (stamp===prior.watermark) {
        if (prior.skew || sample===prior.sample) return;
        // Only a ratio may be revised in the same window. Its TTL still starts at window_end.
        const old=JSON.parse(prior.sample);
        if (s.window_end===undefined || s.observed_at===old.observed_at) throw Error('sample_conflict');
        if (s.observed_at<old.observed_at) return;
        // Preserve the first deadline, even with clock tolerance or a carried shorter TTL.
        const deadline=Math.min(stamp,prior.received)+prior.ttl;
        ttl=Math.min(ttl,deadline-Math.min(stamp,now));
      } else if (s.window_start<prior.watermark) throw Error('overlapping_window');
    }
    const evidence=sha(JSON.stringify([scope,plan,stream_id,sequence,series]));
    this.#db.prepare(`INSERT OR REPLACE INTO e033_latest
      (scope,plan,series,definition,watermark,received,ttl,skew,evidence,sample) VALUES(?,?,?,?,?,?,?,?,?,?)`)
      .run(scope,plan,series,event.definition_id,watermark,now,ttl,Number(skew),evidence,sample);
    return !skew;
  }

  carry(previous,next) {
    checkBinding(previous);
    checkBinding(next);
    const scope=scopeKey(previous);
    if (scope!==scopeKey(next) || previous.planRevision===next.planRevision) throw Error('invalid_carry');
    const old=previous.manifest, target=next.manifest;
    const unchanged=new Map();
    for (const d of target.definitions) {
      if (isDeepStrictEqual(d,old.definitions.find(x=>x.id===d.id)) &&
          isDeepStrictEqual(target.resources.find(x=>x.key===d.resource),old.resources.find(x=>x.key===d.resource))) {
        unchanged.set(d.id,lifetime(next,d));
      }
    }
    return this.#atomic(()=>{
      const key=[scope,next.planRevision];
      if (this.#db.prepare(`SELECT 1 FROM e033_latest WHERE scope=? AND plan=?
        UNION ALL SELECT 1 FROM e033_receipts WHERE scope=? AND plan=? LIMIT 1`).get(...key,...key)) {
        throw Error('invalid_carry');
      }
      // Only unchanged series from the direct predecessor. Never copy receipt/sequence state.
      const copy=this.#db.prepare(`INSERT INTO e033_latest
        (scope,plan,series,definition,watermark,received,ttl,skew,evidence,sample)
        SELECT scope,?,series,definition,watermark,received,MIN(ttl,?),skew,evidence,sample
        FROM e033_latest WHERE scope=? AND plan=? AND definition=?`);
      let count=0;
      for (const [id,ttl] of unchanged) {
        count+=copy.run(next.planRevision,ttl,scope,previous.planRevision,id).changes;
      }
      return count;
    });
  }

  read(binding,now,granted) {
    if (!clock(now)) throw Error('invalid_clock');
    checkBinding(binding);
    const {businessId,environment,planRevision}=binding;
    const definitions=binding.manifest.definitions.filter(d=>!granted||granted.includes(d.resource));
    const rows=this.#db.prepare(`SELECT * FROM e033_latest WHERE scope=? AND plan=?
      AND definition IN (SELECT value FROM json_each(?))`)
      .all(scopeKey(binding),planRevision,JSON.stringify(definitions.map(d=>d.id)));
    const latest=new Map(rows.map(row=>[row.series,row]));
    const checks=definitions.flatMap(def=>combinations(def).map(dimensions=>{
      const key=seriesKey({definition_id:def.id,sample:{dimensions}});
      return project(def,dimensions,latest.get(key),now);
    }));
    const coverage={expected:checks.length,fresh:0,partial:0,missing:0,expired:0,noSamples:0,clockSkew:0};
    for (const {quality} of checks) {
      const key=quality==='no_samples'?'noSamples':quality==='clock_skew'?'clockSkew':quality;
      coverage[key]++;
    }
    // Coverage is evidence quality. Business health requires a separate, authorized rule.
    return {scope:{businessId,environment},planRevision,evaluatedAt:now,health:'unknown',coverage,checks};
  }
}
