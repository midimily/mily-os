import { DatabaseSync } from 'node:sqlite';
export const validJobId = id => typeof id==='string' && /^[a-f0-9]{24}$/.test(id);
/** Metadata only: never persist code, results, prompts or credentials. */
export class ExecutionJournal {
  constructor(path) {
    this.db=new DatabaseSync(path);
    const version=this.db.prepare('PRAGMA user_version').get().user_version;
    if(version!==0&&version!==1){this.db.close();throw new Error('UNSUPPORTED_EXECUTION_SCHEMA')}
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=1000;
      CREATE TABLE IF NOT EXISTS executions(id TEXT PRIMARY KEY, started INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('running','finished')), reason TEXT, metrics TEXT);
      PRAGMA user_version=1;`);
  }
  begin(id,started) {
    if(!validJobId(id)||!Number.isSafeInteger(started))throw new Error('INVALID_JOB');
    this.db.prepare("INSERT INTO executions VALUES(?,?,'running',NULL,NULL)").run(id,started);
  }
  finish(id,reason,metrics) {
    if(!validJobId(id)||!/^[A-Z_]{1,40}$/.test(reason))throw new Error('INVALID_JOB');
    const result=this.db.prepare("UPDATE executions SET status='finished',reason=?,metrics=? WHERE id=?").run(reason,JSON.stringify(metrics),id);
    if(result.changes!==1)throw new Error('MISSING_JOB');
  }
  rows(){return this.db.prepare('SELECT * FROM executions ORDER BY started,id').all()}
  prune(){this.db.exec("DELETE FROM executions WHERE status='finished' AND id NOT IN (SELECT id FROM executions WHERE status='finished' ORDER BY started DESC,id DESC LIMIT 32)")}
  close(){this.db.close()}
}
