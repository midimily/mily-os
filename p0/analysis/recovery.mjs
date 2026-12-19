// Offline operator library. Only copy the cost database, never its directory,
// model credentials, approvals, or trial payloads. No promotion to a live writer.
import {backup,DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {chmodSync,closeSync,constants,copyFileSync,fsyncSync,lstatSync,mkdtempSync,openSync,
  readFileSync,readdirSync,realpathSync,rmSync,statfsSync} from 'node:fs';
import {join} from 'node:path';
import {ledgerPath} from './platform.mjs';
import {costStatus,operatorSnapshot,OUTPUT_LIMIT,USD} from './cost.mjs';
import {schemaDigest} from '../platform/registry.mjs';

const max=16*1024*1024;
const schema='19e00b1bd26d161704b717f802999725037250f3dd99db36c325c81e630022f6';
function require(ok){if(!ok)throw Error('ledger_recovery_refused');}
function folder(dir){
  const s=lstatSync(dir);
  require(s.isDirectory()&&s.uid===process.getuid()&&!(s.mode&0o077)&&realpathSync(dir)===dir);
  const space=statfsSync(dir);
  require(space.bavail*space.bsize>=max*2);
}
function sync(path){
  const fd=openSync(path,'r');
  try{fsyncSync(fd);}finally{closeSync(fd);}
}
function onlyLedger(dir){
  require(readdirSync(dir).join() === 'cost.sqlite');
  const file=ledgerPath(dir);
  require(lstatSync(file).size<=max);
  return file;
}
function pin(file){return createHash('sha256').update(readFileSync(file)).digest('hex');}
function inspect(db,now){
  db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=250');
  require(schemaDigest(db)===schema&&db.prepare('PRAGMA quick_check').get().quick_check==='ok');
  // Cover every UTC month. Do not assume an older hold can be dropped on rollover.
  const invalid=db.prepare(`SELECT 1 FROM analysis_cost WHERE pending NOT IN (0,1)
    OR amount<0 OR input_rate<=0 OR output_rate<=0 OR limit_input<8192
    OR date(day,'+0 days') IS NOT day OR day>?
    OR (pending=0 AND (input IS NULL OR output IS NULL OR input NOT BETWEEN 0 AND limit_input
      OR output NOT BETWEEN 0 AND ? OR amount!=input*input_rate+output*output_rate))
    OR (pending=1 AND (input IS NOT NULL OR output IS NOT NULL OR amount!=limit_input*input_rate+?*output_rate))
    LIMIT 1`).get(new Date(now).toISOString().slice(0,10),OUTPUT_LIMIT,OUTPUT_LIMIT);
  // Pre-R3 history is immutable. The current cap applies to dispatch, never to restoring past charges.
  require(!invalid&&!db.prepare('SELECT 1 FROM analysis_cost GROUP BY substr(day,1,7) HAVING sum(amount)>?').get(100*USD));
  const budget=db.isTransaction?null:operatorSnapshot(db,now);
  const content=createHash('sha256');
  for(const query of ['SELECT * FROM analysis_cost ORDER BY request','SELECT * FROM deliveries ORDER BY seq']){
    content.update(query);
    for(const item of db.prepare(query).iterate())content.update(JSON.stringify(item)+'\n');
  }
  return {budget,content:content.digest('hex')};
}
function read(file,now){
  const db=new DatabaseSync(file,{readOnly:true});
  try{return inspect(db,now);}finally{db.close();}
}

export async function snapshotCosts(source,root,now=Date.now()){
  folder(root);
  const src=ledgerPath(source);
  require(lstatSync(src).size<=max);
  const dir=mkdtempSync(join(root,'cost-snapshot-'));
  const file=join(dir,'cost.sqlite');
  try{
    const db=new DatabaseSync(src,{readOnly:true});
    try{
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=250');
      require(schemaDigest(db)===schema);
      const start=performance.now();
      await backup(db,file,{rate:32,progress(){require(performance.now()-start<15000);}});
    }finally{db.close();}
    chmodSync(file,0o600);
    const witness=read(onlyLedger(dir),now);
    sync(file);sync(dir);sync(root);
    return {dir,pin:pin(file),...witness,verifiedAt:now};
  }catch(e){rmSync(dir,{recursive:true,force:true});throw e;}
}

export function rehearseCosts(dir,expectedPin,root,now=Date.now()){
  folder(root);
  const source=onlyLedger(dir);
  require(!root.startsWith(dir+'/')&&dir!==root&&pin(source)===expectedPin);
  const isolated=mkdtempSync(join(root,'cost-check-'));
  try{
    const target=join(isolated,'cost.sqlite');
    copyFileSync(source,target,constants.COPYFILE_EXCL);
    chmodSync(target,0o600);
    require(pin(onlyLedger(isolated))===expectedPin);
    const witness=read(target,now);
    return {...witness,verifiedAt:now,restore:'verified_isolated',promoted:false,latest:'not_checked'};
  }finally{rmSync(isolated,{recursive:true,force:true});}
}

// Read the current witness in a single snapshot, including the notification queue.
// An equal monthly total alone cannot detect a stale or substituted copy.
export function currentCosts(source,now=Date.now()){
  const file=ledgerPath(source);
  require(lstatSync(file).size<=max);
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN');
    return {...inspect(db,now),budget:costStatus(db,now)};
  }finally{db.close();}
}
export function ledgerPin(dir){
  const file=onlyLedger(dir);
  require(lstatSync(file).size<=max);
  return pin(file);
}
