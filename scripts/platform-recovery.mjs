// Operator-only Mac lab command. Snapshot an E033 test directory, never an arbitrary
// source path. Verification restores to a new private directory with all grants removed.
import {mkdirSync,realpathSync,lstatSync,readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {root} from './lib/foundation.mjs';
import {snapshotPlatform,restorePlatform,verifySnapshot} from '../p0/platform/recovery.mjs';

async function main([mode,id,name,pin,...extra]){
  if(!/^lab-[A-Za-z0-9]{6}$/.test(id??'') || !['snapshot','restore','status'].includes(mode) ||
    extra.length || (mode==='restore' ? !/^snapshot-[a-zA-Z0-9]{6}$/.test(name??'') ||
      !/^[0-9a-f]{64}$/.test(pin??'') : name!==undefined)) throw Error('invalid_arguments');
  process.umask(0o077);
  const home=join(root,'.local','e033b','backups',id);
  mkdirSync(home,{recursive:true,mode:0o700});
  if(realpathSync(home)!==home || lstatSync(home).mode&0o077) throw Error('unsafe_directory');
  const db=new DatabaseSync(join(home,'log.sqlite'));
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS records(
      name TEXT PRIMARY KEY,pin TEXT UNIQUE NOT NULL,created INTEGER NOT NULL,verified INTEGER
    ) STRICT`);
    const rows=db.prepare('SELECT * FROM records ORDER BY created DESC,rowid DESC').all();
    if(mode==='status'){
      const last=rows[0], restored=rows.filter(row=>row.verified).sort((a,b)=>b.verified-a.verified)[0];
      let current='missing';
      if(last) {
        try {await verifySnapshot(join(home,last.name),last.pin);current='digest_matched';}
        catch {current='unverified';}
      }
      return {lastSnapshot:last?.name??null,lastBackupAt:last?.created??null,current,
        lastRestoreAt:restored?.verified??null,lastRestoredSnapshot:restored?.name??null,
        latestRestoreVerified:current==='digest_matched'&&Boolean(last?.verified),service:'not_checked'};
    }
    // Limit local storage without deleting any operator-managed copy.
    if(readdirSync(home).filter(n=>n.startsWith('snapshot-')||n.startsWith('restored-')).length>=8)
      throw Error('copy_capacity');
    if(mode==='snapshot'){
      const saved=await snapshotPlatform(join(root,'.local','e033',id,'platform.sqlite'),home);
      db.prepare('INSERT INTO records(name,pin,created) VALUES(?,?,?)')
        .run(saved.dir.split('/').at(-1),saved.pin,saved.completedAt);
      return saved;
    }
    if(!rows.some(row=>row.name===name && row.pin===pin)) throw Error('unknown_copy');
    const restored=await restorePlatform(join(home,name),pin,home);
    db.prepare('UPDATE records SET verified=? WHERE name=?').run(restored.verifiedAt,name);
    return restored;
  } finally {db.close();}
}
try {console.log(JSON.stringify(await main(process.argv.slice(2))));}
catch(e) {
  console.error(JSON.stringify({error:/^[a-z_]{2,60}$/.test(e.message)?e.message:'recovery_failed',service:'not_started'}));
  process.exitCode=1;
}
