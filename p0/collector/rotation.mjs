// Local Beta only. Hot rows, compressed blocks and replay fences share the
// receipt transaction. Never archive the observation chosen by the live view.
import {createHash} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import {demand} from '../identity/policy.mjs';

const blockSize=512,hotLimit=1024,blockLimit=12,streamLimit=32;
const hash=body=>createHash('sha256').update(body).digest('hex');

export function prepareArchive(db){
  db.exec(`CREATE TABLE IF NOT EXISTS host_blocks(
    block INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL,
    sha TEXT NOT NULL, body BLOB NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS host_receipts(
    kind TEXT NOT NULL, stream TEXT NOT NULL, sequence INTEGER NOT NULL,
    digest TEXT NOT NULL, block INTEGER NOT NULL REFERENCES host_blocks(block) ON DELETE CASCADE,
    PRIMARY KEY(kind,stream,sequence)) STRICT;
    CREATE INDEX IF NOT EXISTS block_rows ON host_receipts(block);
    CREATE TABLE IF NOT EXISTS host_streams(
    kind TEXT NOT NULL, stream TEXT NOT NULL, floor INTEGER NOT NULL DEFAULT 0,
    pruned INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(kind,stream)) STRICT;`);
}

export function archived(db,kind,sample) {
  const {stream_id:stream,sequence}=sample;
  const receipt=db.prepare('SELECT digest FROM host_receipts WHERE kind=? AND stream=? AND sequence=?').get(kind,stream,sequence);
  if(receipt)return receipt;
  const row=db.prepare('SELECT floor FROM host_streams WHERE kind=? AND stream=?').get(kind,stream);
  if(!row){
    demand(db.prepare('SELECT count(*) n FROM host_streams WHERE kind=?').get(kind).n<streamLimit,429,'stream_capacity');
    db.prepare('INSERT INTO host_streams(kind,stream) VALUES(?,?)').run(kind,stream);
  } else demand(sequence>row.floor,409,'sequence_too_old');
}

export function rotateRows(db,kind,installation) {
  if(db.prepare(`SELECT count(*) n FROM ${kind} WHERE installation=?`).get(installation).n<hotLimit)return;
  const rows=db.prepare(`SELECT rowid,stream,sequence,observed,received,digest,body FROM ${kind}
    WHERE installation=? AND rowid<>(SELECT rowid FROM ${kind} WHERE installation=?
      ORDER BY min(observed,received) DESC,received DESC,rowid DESC LIMIT 1)
    ORDER BY received,rowid LIMIT ?`).all(installation,installation,blockSize);
  demand(rows.length===blockSize,503,'invalid_archive');
  const bytes=gzipSync(JSON.stringify(rows),{level:1});
  const {lastInsertRowid:block}=db.prepare('INSERT INTO host_blocks(kind,sha,body) VALUES(?,?,?)').run(kind,hash(bytes),bytes);
  const record=db.prepare('INSERT INTO host_receipts VALUES(?,?,?,?,?)');
  const remove=db.prepare(`DELETE FROM ${kind} WHERE rowid=? AND installation=?`);
  for(const row of rows){
    record.run(kind,row.stream,row.sequence,row.digest,block);
    demand(remove.run(row.rowid,installation).changes===1,503,'archive_changed');
  }
  const old=db.prepare('SELECT block FROM host_blocks WHERE kind=? ORDER BY block DESC LIMIT 1 OFFSET ?').get(kind,blockLimit);
  if(!old)return;
  const advance=db.prepare('UPDATE host_streams SET floor=max(floor,?), pruned=pruned+? WHERE kind=? AND stream=?');
  for(const row of db.prepare('SELECT stream,max(sequence) AS high,count(*) AS n FROM host_receipts WHERE block=? GROUP BY stream').all(old.block))
    demand(advance.run(row.high,row.n,kind,row.stream).changes===1,503,'invalid_archive');
  db.prepare('DELETE FROM host_blocks WHERE block=?').run(old.block);
}

export function archiveStats(db,kind) {
  const blocks=db.prepare('SELECT count(*) n FROM host_blocks WHERE kind=?').get(kind).n;
  const pruned=db.prepare('SELECT coalesce(sum(pruned),0) n FROM host_streams WHERE kind=?').get(kind).n;
  return {blocks,archived:blocks*blockSize,pruned,hotLimit,blockLimit,streamLimit};
}

// Called only on a stopped copy. Verify full archived samples against the
// receipt index without returning payloads to an operator or another scope.
export function verifyArchive(db) {
  demand(!db.prepare('PRAGMA foreign_key_check').get(),503,'invalid_archive');
  const receipts=db.prepare('SELECT stream,sequence,digest FROM host_receipts WHERE kind=? AND block=? ORDER BY rowid');
  for(const {block,kind,body,sha} of db.prepare('SELECT * FROM host_blocks').iterate()){
    demand(hash(body)===sha,503,'invalid_archive');
    const rows=JSON.parse(gunzipSync(body,{maxOutputLength:5*1024*1024}));
    const keys=receipts.all(kind,block);
    demand(keys.length===blockSize&&rows.length===blockSize&&rows.every((r,i)=>
      r.stream===keys[i].stream&&r.sequence===keys[i].sequence&&hash(r.body)===keys[i].digest&&r.digest===keys[i].digest),
      503,'invalid_archive');
  }
}
