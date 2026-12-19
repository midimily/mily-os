// Local operator only. The web process cannot read the expense ledger.
import {createHash} from 'node:crypto';
import {existsSync,lstatSync,renameSync,openSync,closeSync,fsyncSync} from 'node:fs';
import {join} from 'node:path';
import {currentCosts,rehearseCosts,snapshotCosts,ledgerPin} from '../../p0/analysis/recovery.mjs';

const hash=data=>createHash('sha256').update(data).digest('hex');
function require(ok){if(!ok)throw Error('cold_check_refused');}
export async function coldCosts(source,action,tx,inventory,expected,now=Date.now()){
  require(/^[a-f0-9]{32}$/.test(tx)&&/^[a-f0-9]{64}$/.test(inventory));
  const seal=action==='cold-seal';
  require(seal?expected===undefined:action==='cold-check'&&/^[a-f0-9]{64}$/.test(expected));
  const before=currentCosts(source,now);
  const dir=join(source,'cold-'+tx);
  if(seal && !lstatSync(dir,{throwIfNoEntry:false})){
    const snapshot=await snapshotCosts(source,source,now);
    // The B operator holds the management lock and never overwrites a prior sealed copy.
    require(!existsSync(dir));
    renameSync(snapshot.dir,dir);
    const fd=openSync(source,'r');
    try{fsyncSync(fd);}finally{closeSync(fd);}
  }
  const digest=ledgerPin(dir);
  const pin=hash(JSON.stringify(['e042-cold-v1',tx,inventory,digest]));
  require(seal||pin===expected);
  const restored=rehearseCosts(dir,digest,source,now);
  const after=currentCosts(source,now);
  require(before.content===after.content&&after.content===restored.content);
  return {pin,ledger:'matched_at_check',pending:after.budget.pending,limitNanoUsd:after.budget.limitNanoUsd,
    outbound:false,promoted:false,latestOffsite:'not_checked'};
}
