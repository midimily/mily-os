// Offline maintenance only. Production approval is never derived from a test credential.
import {createPublicKey} from 'node:crypto';
import {lstatSync,realpathSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {readPrivate} from '../../p0/platform/private-file.mjs';
import {verifyApproval} from '../../p0/platform/activation.mjs';
import {PlatformRegistry,schemaDigest} from '../../p0/platform/registry.mjs';
import {pilotScope,checkPilotStore} from '../../p0/platform/production.mjs';
import {stagePilot} from '../e039/provision.mjs';

function require(ok){if(!ok)throw Error('pilot_refused');}
const id=pilotScope.installationId;
function privatePath(file,dir=false){
  const st=lstatSync(file);
  require(realpathSync(file)===file&&st.uid===process.getuid()&&!(st.mode&0o077)&&
    (dir?st.isDirectory():st.isFile()&&st.nlink===1&&st.size>0&&st.size<=64*1024*1024));
}

export function inspect(folder,pem,now=Date.now()){
  if(!lstatSync(folder,{throwIfNoEntry:false}))return {production:'absent'};
  privatePath(folder,true);
  const path=join(folder,'platform.sqlite'),signed=join(folder,'activation.json');
  const files=readdirSync(folder).sort().join(',');
  require(['activation.json,platform.sqlite','platform.sqlite'].includes(files));
  privatePath(path);
  const db=new DatabaseSync(path,{readOnly:true});
  try{
    db.exec('PRAGMA trusted_schema=OFF;PRAGMA busy_timeout=500;BEGIN');
    require(schemaDigest(db)===PlatformRegistry.schemaDigest());
    const roles=db.prepare('SELECT count(*) n FROM e033_roles').get().n;
    if(files==='platform.sqlite'){
      require(roles===0);
      return {production:'revoked'};
    }
    const a=verifyApproval(readPrivate(signed),pem,'production');
    checkPilotStore(db,a);
    const rows=['collector','reader'].map(role=>db.prepare(
      'SELECT generation,issued,expires,action FROM e033_authorizations WHERE installation=? AND role=? ORDER BY generation DESC LIMIT 1'
    ).get(id,role));
    require(rows.every(r=>r&&r.action!=='revoke'&&r.generation===rows[0].generation&&r.issued<=now));
    require(a.issuedAt<=now);
    const expiresAt=Math.min(a.expiresAt,...rows.map(r=>r.expires));
    const usage=db.prepare('SELECT utc_day,points FROM e033_usage WHERE installation=?').get(id);
    const day=Math.floor(now/86400000);
    require(!usage||usage.utc_day<=day);
    const used=usage?.utc_day===day?usage.points:0;
    require(used>=0&&used<=320);
    const received=db.prepare('SELECT received FROM e033_activity WHERE installation=? AND plan=?').get(id,a.planRevision);
    return {production:expiresAt>now?'configured':'expired',revision:'1.0.0',planRevision:a.planRevision,
      issuedAt:a.issuedAt,committedAt:Math.max(...rows.map(r=>r.issued)),expiresAt,
      generation:rows[0].generation,used,remaining:320-used,lastReceivedMs:received?.received??null};
  }finally{db.close();}
}

export async function pilotControl({action,instance,destination,pem,testPem,grant}){
  require(!createPublicKey(pem).equals(createPublicKey(testPem)));
  privatePath(instance,true);
  const source=join(instance,'resources-production');
  const state=inspect(source,pem);
  if(action==='production-status')return state;
  const operation=action.replace(/^validate-/,'').replace(/-production$/,'');
  require(['authorize','rotate','revoke'].includes(operation));
  const first=operation==='authorize',enabled=operation!=='revoke';
  require(first?state.production==='absent':['configured','expired'].includes(state.production));
  if(enabled){
    const a=verifyApproval(grant,pem,'production'),now=Date.now();
    require(a.issuedAt<=now&&now-a.issuedAt<900000&&now<a.expiresAt);
    const digests=[a.planRevision,a.collectorDigest,a.readerDigest];
    require(new Set(digests).size===3);
    const test=join(instance,'resources','activation.json');
    if(lstatSync(test,{throwIfNoEntry:false})){
      const t=verifyApproval(readPrivate(test),testPem);
      require(new Set([...digests,t.collectorDigest,t.readerDigest,t.planRevision]).size===6);
    }
    if(!first){
      const prev=verifyApproval(readPrivate(join(source,'activation.json')),pem,'production');
      require(a.planRevision===prev.planRevision&&a.issuedAt>Math.max(state.committedAt,prev.issuedAt)&&
        new Set([...digests,prev.collectorDigest,prev.readerDigest]).size===5);
    }
  }else require(!grant);
  if(action.startsWith('validate-'))return {ok:true};
  await stagePilot({source:first?undefined:source,destination,pem,grant,action:first?'enroll':operation});
  const after=inspect(destination,pem);
  require(after.production===(enabled?'configured':'revoked'));
  return after;
}
