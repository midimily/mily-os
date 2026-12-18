// Local operator only. The inventory digest is kept outside the backup. A restored
// copy has no grants, pending approvals or running process identity. Never overwrite
// a live database or claim that opening a backup restores service.
import {DatabaseSync,backup} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {chmodSync,closeSync,constants,copyFileSync,createReadStream,fsyncSync,lstatSync,
  mkdtempSync,openSync,readFileSync,readdirSync,realpathSync,rmSync,statfsSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {PlatformRegistry,schemaDigest} from './registry.mjs';
import {parseJson} from '../../tools/monitoring-kit/input.mjs';

const MAX=64*1024*1024, basename='platform.sqlite';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function check(ok,reason){if(!ok) throw Error(reason);}
function safe(path,folder=false) {
  const s=lstatSync(path);
  check(realpathSync(path)===resolve(path) && (folder?s.isDirectory():s.isFile()&&s.nlink===1) &&
    !(s.mode&0o077) && s.uid===process.getuid(),'unsafe_path');
  return s;
}
function space(dir,bytes){
  const stat=statfsSync(dir);
  check(stat.bavail*stat.bsize>=bytes+8*1024*1024,'insufficient_space');
}
async function digest(file){
  const hash=createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
function sync(path){
  const fd=openSync(path,'r');
  try {fsyncSync(fd);} finally {closeSync(fd);}
}
function validate(db,isolated) {
  db.exec('PRAGMA trusted_schema=OFF;PRAGMA busy_timeout=1000;PRAGMA foreign_keys=ON');
  check(schemaDigest(db)===PlatformRegistry.schemaDigest(),'unexpected_schema');
  check(db.prepare('PRAGMA quick_check').get().quick_check==='ok' &&
    !db.prepare('PRAGMA foreign_key_check').get(),'integrity_failure');
  if(isolated) {
    check(!db.prepare("SELECT 1 FROM e033_roles UNION ALL SELECT 1 FROM e033_pulse UNION ALL SELECT 1 FROM e033_changes WHERE state='pending' LIMIT 1").get(),'unsafe_recovery');
  }
}
function verifyCopy(file) {
  const db=new DatabaseSync(file,{readOnly:true});
  try {validate(db,true);} finally {db.close();}
}
export async function snapshotPlatform(source,root) {
  safe(root,true);
  const size=safe(source).size;
  check(size>0 && size<=MAX,'unsupported_size');
  space(root,2*size);
  const dir=mkdtempSync(join(root,'snapshot-'));
  const file=join(dir,basename),start=Date.now();
  try {
    const db=new DatabaseSync(source,{readOnly:true});
    try {
      db.exec('PRAGMA trusted_schema=OFF;PRAGMA busy_timeout=1000;');
      check(schemaDigest(db)===PlatformRegistry.schemaDigest(),'unexpected_schema');
      await backup(db,file,{rate:32,progress:()=>{
        check(Date.now()-start<30000,'snapshot_timeout');
      }});
    } finally {db.close();}
    chmodSync(file,0o600);
    const copy=new DatabaseSync(file);
    try {
      validate(copy,false);
      copy.exec(`PRAGMA secure_delete=ON; PRAGMA synchronous=FULL;
        BEGIN IMMEDIATE;
        DELETE FROM e033_roles;
        DELETE FROM e033_pulse;
        UPDATE e033_changes SET state='rejected',reason='grant_revoked',decided=unixepoch()*1000 WHERE state='pending';
        COMMIT; VACUUM;`);
    } finally {copy.close();}
    verifyCopy(file);
    const bytes=safe(file).size;
    check(bytes<=MAX && readdirSync(dir).length===1,'unexpected_copy');
    sync(file);
    const manifest={format:1,profile:'e033b-quarantine',startedAt:start,completedAt:Date.now(),
      bytes,sha256:await digest(file)};
    const data=Buffer.from(JSON.stringify(manifest)+'\n');
    writeFileSync(join(dir,'inventory.json'),data,{flag:'wx',mode:0o600,flush:true});
    sync(dir);sync(root);
    return {dir,pin:sha(data),bytes,completedAt:manifest.completedAt,backup:'verified',restore:'not_checked'};
  } catch(e){rmSync(dir,{recursive:true,force:true});throw e;}
}

export async function verifySnapshot(dir,pin) {
  safe(dir,true);
  check(readdirSync(dir).sort().join(',')==='inventory.json,platform.sqlite','unexpected_inventory');
  const path=join(dir,'inventory.json');
  check(safe(path).size<=1024,'bad_inventory');
  const raw=readFileSync(path);
  check(sha(raw)===pin,'pin_mismatch');
  const m=parseJson(raw);
  const source=join(dir,basename);
  check(m.format===1 && m.profile==='e033b-quarantine' && Number.isSafeInteger(m.startedAt) &&
    m.startedAt>0 && Number.isSafeInteger(m.completedAt) && m.startedAt<=m.completedAt &&
    m.completedAt<=Date.now()+5000 && m.bytes>0 && m.bytes<=MAX && m.bytes===safe(source).size &&
    m.sha256===await digest(source),'invalid_snapshot');
  return m;
}

export async function restorePlatform(dir,pin,root) {
  const started=Date.now();
  safe(root,true);
  const m=await verifySnapshot(dir,pin);
  check(!resolve(root).startsWith(resolve(dir)+'/')&&resolve(root)!==resolve(dir),'invalid_destination');
  space(root,m.bytes);
  const dest=mkdtempSync(join(root,'restored-'));
  const target=join(dest,basename);
  try {
    copyFileSync(join(dir,basename),target,constants.COPYFILE_EXCL);
    chmodSync(target,0o600);
    check(safe(target).size===m.bytes && await digest(target)===m.sha256,'copy_mismatch');
    verifyCopy(target);
    sync(target);sync(dest);sync(root);
    return {dir:dest,pin,backupCompletedAt:m.completedAt,verifiedAt:Date.now(),
      restore:'verified_isolated',grants:0,service:'not_started',elapsedMs:Date.now()-started};
  } catch(e){rmSync(dest,{recursive:true,force:true});throw e;}
}
