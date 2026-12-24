// Local Beta cold recovery. A snapshot can be used once, only while the
// authoritative control database still identifies it as the latest state.
// The control database never travels in the snapshot.
import {DatabaseSync} from 'node:sqlite';
import {chmodSync,lstatSync,mkdtempSync,realpathSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {demand,read,regular,hash} from './release.mjs';

const name='recovery.json';
export function createControl(instance){
  const folder=mkdtempSync(join(dirname(instance),'.beta-control-'));
  const path=join(folder,'current.sqlite');
  const db=new DatabaseSync(path);
  try{
    chmodSync(path,0o600);
    db.exec('CREATE TABLE authority(id INTEGER PRIMARY KEY CHECK(id=1), active TEXT NOT NULL, checksum TEXT) STRICT');
    db.prepare('INSERT INTO authority VALUES(1,?,NULL)').run(instance);
    writeFileSync(join(instance,name),JSON.stringify({path}),{flag:'wx',mode:0o600,flush:true});
  }finally{db.close();}
}

function update(instance,fn){
  const {path}=read(regular(join(instance,name)));
  const stat=lstatSync(regular(path));
  demand(realpathSync(path)===path&&stat.uid===process.getuid()&&stat.nlink===1&&!(stat.mode&0o077)&&
    /\/\.beta-control-[a-zA-Z0-9]+\/current\.sqlite$/.test(path),'Invalid recovery control');
  const db=new DatabaseSync(path);
  try{
    db.exec('PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE');
    const changes=fn(db);
    demand(changes===1,'Stale checkpoint or retired instance');
    db.exec('COMMIT');
  }finally{db.close();}
}

export function invalidate(instance,manifest){
  if(manifest.betaTest?.multi)update(instance,db=>db.prepare('UPDATE authority SET checksum=NULL WHERE id=1 AND active=?').run(instance).changes);
}
export function checkActiveInstance(instance){
  update(instance,db=>db.prepare('SELECT count(*) n FROM authority WHERE id=1 AND active=?').get(instance).n);
}
export function seal(instance,snapshot){
  const checksum=hash(join(snapshot,'snapshot.json'));
  update(instance,db=>db.prepare('UPDATE authority SET checksum=? WHERE id=1 AND active=?').run(checksum,instance).changes);
}
export function checkCheckpoint(snapshot,checksum){
  update(snapshot,db=>db.prepare('SELECT count(*) n FROM authority WHERE id=1 AND checksum=?').get(checksum).n);
}
export function claim(destination,checksum){
  // Hold the authority lock across the compare-and-swap. A concurrent start
  // invalidates the checkpoint first or fails against the new active path.
  update(destination,db=>db.prepare('UPDATE authority SET active=?,checksum=NULL WHERE id=1 AND checksum=?')
    .run(destination,checksum).changes);
}
