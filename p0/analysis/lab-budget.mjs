// Isolated P0-07 exercise. Integer test units have no currency or vendor price attached.
import {DatabaseSync} from 'node:sqlite';

function requireLab(ok, reason) {
  if (!ok) throw Error(reason);
}
const count = n => Number.isSafeInteger(n) && n >= 0;
const units = (policy,input,output) => {
  requireLab(count(input) && count(output) && input <= policy.maxInput && output <= policy.maxOutput,'unverified_usage');
  const n = policy.inputUnits * input + policy.outputUnits * output;
  requireLab(count(n),'unsafe_cost');
  return n;
};

export class LabBudget {
  #db;
  #policy;
  #maximum;
  constructor(file,policy) {
    for (const field of ['maxInput','maxOutput','inputUnits','outputUnits','dailyCalls','dailyUnits','monthlyUnits'])
      requireLab(count(policy[field]) && policy[field] > 0,'invalid_lab_budget');
    this.#policy = Object.freeze({...policy});
    this.#maximum = units(this.#policy,policy.maxInput,policy.maxOutput);
    this.#db = new DatabaseSync(file);
    try {
      this.#db.exec(`
        PRAGMA busy_timeout=500;
        PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS charges(
          request_id TEXT PRIMARY KEY, day TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount>=0),
          pending INTEGER NOT NULL CHECK(pending IN (0,1))
        ) STRICT;
        CREATE UNIQUE INDEX IF NOT EXISTS single_pending ON charges(pending) WHERE pending=1;
      `);
    } catch (e) { this.close(); throw e; }
  }
  close() { this.#db.close(); }
  reserve(id,now) {
    requireLab(/^[a-f0-9]{64}$/.test(id) && count(now),'invalid_reservation');
    const day = new Date(now).toISOString().slice(0,10);
    const p = this.#policy;
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const total = this.#db.prepare(`
        SELECT COUNT(*) FILTER(WHERE day=?) AS calls,
          COALESCE(SUM(amount) FILTER(WHERE day=?),0) AS today, COALESCE(SUM(amount),0) AS month
        FROM charges WHERE substr(day,1,7)=?
      `).get(day,day,day.slice(0,7));
      requireLab(!this.#db.prepare('SELECT 1 FROM charges WHERE pending=1 OR request_id=?').get(id),'held_or_duplicate');
      requireLab(total.calls < p.dailyCalls && total.today <= p.dailyUnits-this.#maximum &&
        total.month <= p.monthlyUnits-this.#maximum,'budget_exhausted');
      this.#db.prepare('INSERT INTO charges VALUES(?,?,?,1)').run(id,day,this.#maximum);
      this.#db.exec('COMMIT');
    } catch(e) { this.#db.exec('ROLLBACK'); throw e; }
  }
  settle(id,usage) {
    const amount = units(this.#policy,usage?.input,usage?.output);
    const result = this.#db.prepare('UPDATE charges SET amount=?, pending=0 WHERE request_id=? AND pending=1 AND amount>=?')
      .run(amount,id,amount);
    requireLab(result.changes===1,'not_reserved');
    return amount;
  }
}
