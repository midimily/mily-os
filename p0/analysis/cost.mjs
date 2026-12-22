// One database for all installations on the platform. All arithmetic is in
// integer billionths of a US dollar. A pending call blocks further dispatch.
import {DatabaseSync} from 'node:sqlite';
import {chmodSync} from 'node:fs';
import {Outbox,deliveryStatus} from '../platform/notifications.mjs';
export const USD=1_000_000_000, MONTHLY_WARNING=6*USD, MONTHLY_LIMIT=10*USD;
const warningId=month=>'openai-budget-'+month;
const warningTarget='openai_budget';
export const OUTPUT_LIMIT=256;
const uint=n=>Number.isSafeInteger(n)&&n>=0;
function requireCost(ok,code) { if(!ok) throw Error(code); }
function dayKey(now) {
  requireCost(uint(now)&&now<253402300800000,'invalid_clock');
  return new Date(now).toISOString().slice(0,10);
}

// Read-only operator projection. Never expose global costs to a tenant or the provider.
export function costStatus(db,now=Date.now()) {
  const day=dayKey(now),month=day.slice(0,7);
  const totals=db.prepare(`SELECT COALESCE(SUM(amount),0) committedNanoUsd,
    COALESCE(SUM(amount) FILTER(WHERE pending=0),0) settledNanoUsd,
    COALESCE(SUM(amount) FILTER(WHERE day=?),0) todayNanoUsd,
    count(*) calls, count(*) FILTER(WHERE day=?) todayCalls,
    EXISTS(SELECT 1 FROM analysis_cost WHERE pending=1) AS held
    FROM analysis_cost WHERE day>=? AND day<=?`).get(day,day,month+'-01',month+'-31');
  const {held,...usage}=totals;
  return {month,...usage,pending:!!held,limitNanoUsd:MONTHLY_LIMIT,
    reservedNanoUsd:usage.committedNanoUsd-usage.settledNanoUsd,
    warningThresholdNanoUsd:MONTHLY_WARNING,warningActive:usage.settledNanoUsd>=MONTHLY_WARNING,
    remainingNanoUsd:Math.max(0,MONTHLY_LIMIT-usage.committedNanoUsd)};
}

// Keep the operator's read-only snapshot consistent even during a settlement.
export function operatorSnapshot(db,now) {
  db.exec('BEGIN');
  try {
    const status=costStatus(db,now);
    const hasQueue=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='deliveries'").get();
    return {...status,warningDelivery:hasQueue?deliveryStatus(db,warningTarget,warningId(status.month)):null};
  } finally {db.exec('ROLLBACK');}
}

export function reservationTerms(policy) {
  const {model,inputRate,outputRate,inputCeiling,dailyCalls,validUntil}=policy;
  // Use operator-approved worst-case rates incl. any applicable surcharges.
  requireCost(typeof model==='string'&&/^[a-z0-9.-]{2,72}-\d{4}-\d{2}-\d{2}$/.test(model)&&
    [inputRate,outputRate,inputCeiling,dailyCalls,validUntil].every(n=>uint(n)&&n>0)&&
    (dailyCalls<=50||(policy.mode==='five_minute'&&dailyCalls===288&&
      model==='gpt-5.4-nano-2026-03-17'&&inputRate===200&&outputRate===1250&&inputCeiling===8192))&&
    inputCeiling>=8192,'invalid_price_policy');
  const dailyLimit=policy.dailyLimitNanoUsd??MONTHLY_LIMIT;
  requireCost(uint(dailyLimit)&&dailyLimit<=MONTHLY_LIMIT,'invalid_daily_cap');
  const max=inputRate*inputCeiling+outputRate*OUTPUT_LIMIT;
  requireCost(uint(max)&&max<=MONTHLY_LIMIT,'invalid_reservation');
  return {model,inputRate,outputRate,inputCeiling,dailyCalls,validUntil,dailyLimit,max};
}

// Shared arithmetic for read-only preflight and the actual atomic reservation.
export function withinBudget(status,{dailyCalls,dailyLimit,max}) {
  return status.todayCalls<dailyCalls && status.todayNanoUsd<=dailyLimit-max && status.remainingNanoUsd>=max;
}

export class CostLedger {
  #db;
  #outbox;
  #onWarning;
  #clock;
  constructor(file,{existing=false,onWarning,clock=Date.now}={}) {
    this.#clock=clock;
    this.#onWarning=onWarning;
    const db=this.#db=new DatabaseSync(file);
    try {
      if(file!==':memory:') chmodSync(file,0o600);
      if(existing) requireCost(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='analysis_cost'").get(),'unprovisioned_ledger');
      db.exec(`PRAGMA busy_timeout=500; PRAGMA synchronous=FULL; PRAGMA max_page_count=4096;
        CREATE TABLE IF NOT EXISTS analysis_cost(
          request TEXT PRIMARY KEY, scope TEXT NOT NULL, day TEXT NOT NULL, model TEXT NOT NULL,
          input_rate INTEGER NOT NULL, output_rate INTEGER NOT NULL, limit_input INTEGER NOT NULL,
          input INTEGER, output INTEGER, amount INTEGER NOT NULL, pending INTEGER NOT NULL
        ) STRICT;
        CREATE UNIQUE INDEX IF NOT EXISTS single_analysis ON analysis_cost(pending) WHERE pending=1;
        CREATE INDEX IF NOT EXISTS analysis_day ON analysis_cost(day);`);
      this.#outbox=new Outbox(db,warningTarget);
      // Upgrade an existing current-month ledger without replaying historic months.
      const now=clock();
      if(costStatus(db,now).warningActive) this.#transaction(()=>this.#recordWarning(now,now));
    } catch(error) {db.close();throw error;}
  }
  close() {this.#db.close();}
  status(now=this.#clock()) {return operatorSnapshot(this.#db,now);}
  flushWarning(send,now=this.#clock()) {
    return this.#outbox.flush(send,now,warningId(dayKey(now).slice(0,7)));
  }
  // The reservation day owns the charge even if the response arrives in the next month.
  #recordWarning(day,confirmedAt) {
    const status=costStatus(this.#db,day);
    const id=warningId(status.month);
    if(!status.warningActive||this.#outbox.status(id)) return null;
    this.#outbox.enqueue({id,action:'threshold_reached',confirmedAt},`monthly_spend_${MONTHLY_WARNING/USD}_usd`);
    return Object.freeze({id,month:status.month,thresholdNanoUsd:MONTHLY_WARNING,limitNanoUsd:MONTHLY_LIMIT});
  }
  #transaction(work) {
    const db=this.#db;
    db.exec('BEGIN IMMEDIATE');
    let warning;
    try {
      warning=work();
      db.exec('COMMIT');
    } catch(e) {if(db.isTransaction) db.exec('ROLLBACK');throw e;}
    // Logging and channel failures must never turn a settled call back into a pending one.
    if(warning) {
      try {this.#onWarning?.(warning);} catch { /* the durable event remains available */ }
    }
  }
  budget(scope,policy) {
    const {model,inputRate,outputRate,inputCeiling,dailyCalls,validUntil,dailyLimit,max}=reservationTerms(policy);
    const db=this.#db;
    return {
      reserve:(id,now)=>{
        const day=dayKey(now);
        requireCost(now<validUntil&&/^[0-9a-f]{64}$/.test(id),'expired_or_invalid');
        db.exec('BEGIN IMMEDIATE');
        try {
          const s=costStatus(db,now);
          requireCost(!s.pending&&!db.prepare('SELECT 1 FROM analysis_cost WHERE day>? OR request=?').get(day,id),
            'blocked_or_repeated');
          requireCost(withinBudget(s,{dailyCalls,dailyLimit,max}),'budget_exhausted');
          db.prepare('INSERT INTO analysis_cost VALUES(?,?,?,?,?,?,?,NULL,NULL,?,1)')
            .run(id,scope,day,model,inputRate,outputRate,inputCeiling,max);
          db.exec('COMMIT');
        } catch(e) {if(db.isTransaction) db.exec('ROLLBACK');throw e;}
      },
      settle:(id,usage)=>{
        const input=usage?.input,output=usage?.output;
        requireCost(uint(input)&&uint(output)&&input<=inputCeiling&&output<=OUTPUT_LIMIT,'unverified_usage');
        const amount=input*inputRate+output*outputRate;
        this.#transaction(()=>{
          const row=db.prepare(`UPDATE analysis_cost SET input=?,output=?,amount=?,pending=0
            WHERE request=? AND pending=1 AND scope=? AND model=? AND input_rate=? AND output_rate=? AND limit_input=?
            RETURNING day`).get(input,output,amount,id,scope,model,inputRate,outputRate,inputCeiling);
          requireCost(row,'not_reserved');
          return this.#recordWarning(Date.parse(row.day+'T00:00:00Z'),this.#clock());
        });
        return amount;
      }
    };
  }
}
