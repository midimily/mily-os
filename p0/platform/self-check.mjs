// A successful timer tick must commit a real SQLite transaction. Reading this report
// never advances the timer. The public status contains no paths, scopes or counters
// for other installations.
import {statfsSync} from 'node:fs';
import {randomBytes} from 'node:crypto';

export const PERIOD=30000;
export const FRESH_FOR=90000;
const mib=1024*1024;

export function classify({last, now, failed, free, pages, limit, rss}) {
  const reasons=[];
  if (!last) reasons.push('no_commit');
  else if (last.committedAt>now+5000) reasons.push('clock_skew');
  else if (now-last.committedAt>=FRESH_FOR) reasons.push('timer_stalled');
  if (failed) reasons.push('commit_failed');
  if (!Number.isSafeInteger(free) || free<0) reasons.push('space_unknown');
  else if (free<64*mib) reasons.push('disk_pressure');
  if (!(limit>0 && pages>=0)) reasons.push('storage_unknown');
  else if (pages>=limit*0.9) reasons.push('database_pressure');
  if (rss>=192*mib) reasons.push('process_pressure');
  const status=failed || reasons.includes('timer_stalled')?'unavailable':
    reasons.some(r=>['no_commit','clock_skew','space_unknown','storage_unknown'].includes(r))?'unknown':
    reasons.length?'degraded':'ready';
  return {format:1,subject:'mily-platform',status,reasons,observedAt:now,
    bootId:last?.bootId??null,sequence:last?.sequence??null,committedAt:last?.committedAt??null,
    notifications:'not_configured',model:'disabled',businessHealth:'unknown'};
}

export class SelfCheck {
  #db;
  #filename;
  #boot=randomBytes(16).toString('hex');
  #last;
  #failed=false;
  constructor(db,filename) {
    this.#db=db;
    this.#filename=filename;
    db.exec(`CREATE TABLE IF NOT EXISTS e033_pulse(
      id INTEGER PRIMARY KEY CHECK(id=1), boot TEXT NOT NULL,
      seq INTEGER NOT NULL, committed INTEGER NOT NULL
    ) STRICT`);
  }
  // One bounded write per interval, regardless of the number of readers.
  tick(now=Date.now()) {
    try {
      if (this.#db.isTransaction || !Number.isSafeInteger(now) || now<=0) throw Error('invalid_tick');
      const sequence=(this.#last?.sequence??0)+1;
      this.#db.prepare('INSERT OR REPLACE INTO e033_pulse VALUES(1,?,?,?)').run(this.#boot,sequence,now);
      this.#last={bootId:this.#boot,sequence,committedAt:now};
      this.#failed=false;
    } catch {this.#failed=true;}
    return !this.#failed;
  }
  report(now) {
    const db=this.#db;
    const row=db.prepare('SELECT boot,seq,committed FROM e033_pulse WHERE id=1').get();
    const last=this.#last;
    const failed=this.#failed || Boolean(last &&
      (row?.boot!==this.#boot || row.seq!==last.sequence || row.committed!==last.committedAt));
    let free;
    try {
      if (this.#filename!==':memory:') {
        const space=statfsSync(this.#filename);
        free=space.bavail*space.bsize;
      }
    } catch { /* unknown */ }
    const pages=db.prepare('PRAGMA page_count').get().page_count-db.prepare('PRAGMA freelist_count').get().freelist_count;
    const limit=db.prepare('PRAGMA max_page_count').get().max_page_count;
    return classify({last,now,failed,free,pages,limit,rss:process.memoryUsage.rss()});
  }
}

export function startPulse(registry) {
  registry.tick();
  const timer=setInterval(()=>registry.tick(),PERIOD);
  timer.unref();
  return ()=>clearInterval(timer);
}
