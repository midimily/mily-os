import {DatabaseSync} from 'node:sqlite';
import {randomBytes} from 'node:crypto';
import {chmodSync} from 'node:fs';
import {validateSample} from './protocol.mjs';
export class HostQueue {
 #db;
 #validate;
 constructor(path,validator=validateSample){this.#validate=validator;this.#db=new DatabaseSync(path);try{if(this.#db.prepare('PRAGMA user_version').get().user_version>1)throw new Error('Unsupported queue schema');this.#db.exec(`PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA max_page_count=256;
 CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY,stream TEXT NOT NULL,seq INTEGER NOT NULL,dropped INTEGER NOT NULL,failures INTEGER NOT NULL,next_attempt INTEGER NOT NULL,paused INTEGER NOT NULL) STRICT;
 CREATE TABLE IF NOT EXISTS queue(seq INTEGER PRIMARY KEY,body TEXT NOT NULL) STRICT;PRAGMA user_version=1;`);this.#db.prepare('INSERT OR IGNORE INTO state VALUES(1,?,0,0,0,0,0)').run(randomBytes(16).toString('hex'));chmodSync(path,0o600)}catch(e){this.#db.close();throw e}}
 close(){this.#db.close()}
 enqueue(values,observedAt){this.#db.exec('BEGIN IMMEDIATE');try{const s=this.#db.prepare('SELECT * FROM state WHERE id=1').get(),seq=s.seq+1,sample=this.#validate({schema_version:1,stream_id:s.stream,sequence:seq,observed_at:observedAt,values});if(this.#db.prepare('SELECT count(*) n FROM queue').get().n>=128){this.#db.exec('DELETE FROM queue WHERE seq=(SELECT min(seq) FROM queue); UPDATE state SET dropped=dropped+1 WHERE id=1')}
 this.#db.prepare('INSERT INTO queue VALUES(?,?)').run(seq,JSON.stringify(sample));this.#db.prepare('UPDATE state SET seq=? WHERE id=1').run(seq);this.#db.exec('COMMIT');return sample}catch(e){this.#db.exec('ROLLBACK');throw e}}
 next(now=Date.now()){const s=this.#db.prepare('SELECT * FROM state WHERE id=1').get();if(s.paused||s.next_attempt>now)return null;const row=this.#db.prepare('SELECT body FROM queue ORDER BY seq LIMIT 1').get();return row?JSON.parse(row.body):null}
 acknowledge(receipt){this.#db.exec('BEGIN IMMEDIATE');try{const first=this.#db.prepare('SELECT body FROM queue ORDER BY seq LIMIT 1').get(),sample=first?JSON.parse(first.body):null;if(!sample||receipt?.stream_id!==sample.stream_id||receipt.sequence!==sample.sequence||!['stored','duplicate'].includes(receipt.status))throw new Error('Invalid receipt');this.#db.prepare('DELETE FROM queue WHERE seq=?').run(sample.sequence);this.#db.exec('UPDATE state SET failures=0,next_attempt=0 WHERE id=1; COMMIT')}catch(e){this.#db.exec('ROLLBACK');throw e}}
 failed(status,now=Date.now()){const s=this.#db.prepare('SELECT failures FROM state WHERE id=1').get();this.#db.prepare('UPDATE state SET failures=failures+1,next_attempt=?,paused=? WHERE id=1').run(now+Math.min(60000,1000*2**Math.min(s.failures,6)),[400,401,403,409].includes(status)?1:0)}
 status(){const s=this.#db.prepare('SELECT dropped,failures,next_attempt,paused FROM state WHERE id=1').get();return{...s,queued:this.#db.prepare('SELECT count(*) n FROM queue').get().n}}
}
