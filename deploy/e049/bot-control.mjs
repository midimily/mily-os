// Offline registration for the single E049 resource. Runs as the platform account.
import {DatabaseSync} from 'node:sqlite';
import {lstatSync,realpathSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {readPrivate} from '../../p0/platform/private-file.mjs';
import {verifyApproval} from '../../p0/platform/activation.mjs';
import {checkBotStore} from '../../p0/platform/production.mjs';
import {PlatformRegistry,schemaDigest} from '../../p0/platform/registry.mjs';
import {stageBot} from '../e039/provision.mjs';
import {botScope} from '../../tools/monitoring-kit/bot-source.mjs';

function check(ok){if(!ok)throw Error('bot_registry_refused');}
function file(path,dir=false){
  const s=lstatSync(path);
  check(realpathSync(path)===path&&s.uid===process.getuid()&&!(s.mode&0o077)&&
    (dir?s.isDirectory():s.isFile()&&s.nlink===1&&s.size>0&&s.size<=64*1024*1024));
  return path;
}
const id=botScope.installationId;
export function inspectBot(dir,pem,now=Date.now()){
  if(!lstatSync(dir,{throwIfNoEntry:false}))return {state:'absent'};
  const names=readdirSync(file(dir,true)).sort().join(',');
  check(['activation.json,platform.sqlite','platform.sqlite'].includes(names));
  const db=new DatabaseSync(file(join(dir,'platform.sqlite')),{readOnly:true});
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=500; BEGIN');
    check(schemaDigest(db)===PlatformRegistry.schemaDigest());
    const scopes=db.prepare('SELECT installation FROM e033_scopes').all();
    check(scopes.length===1&&scopes[0].installation===id);
    if(names==='platform.sqlite'){
      check(db.prepare('SELECT count(*) n FROM e033_roles').get().n===0);
      return {state:'revoked'};
    }
    const a=verifyApproval(readPrivate(file(join(dir,'activation.json'))),pem,'production',true);
    checkBotStore(db,a);
    const [c,r]=['collector','reader'].map(role=>db.prepare(
      'SELECT generation,issued,expires,action FROM e033_authorizations WHERE installation=? AND role=? ORDER BY generation DESC LIMIT 1'
    ).get(id,role));
    check(c&&r&&c.generation===r.generation&&[c,r].every(x=>x.action!=='revoke'&&x.issued<=now));
    const expiresAt=Math.min(c.expires,r.expires,a.expiresAt);
    const u=db.prepare('SELECT utc_day,points FROM e033_usage WHERE installation=?').get(id);
    const day=Math.floor(now/86400000),used=u?.utc_day===day?u.points:0;
    check(a.issuedAt<=now&&(!u||u.utc_day<=day)&&used>=0&&used<=320);
    const result={state:expiresAt>now?'configured':'expired',generation:c.generation,
      issuedAt:a.issuedAt,expiresAt,used,remaining:320-used,window:null};
    const p=db.prepare('SELECT received,sample,watermark,ttl FROM e033_latest WHERE plan=?').get(a.planRevision);
    if(p&&p.received>=a.issuedAt){
      const s=JSON.parse(p.sample);
      const {sent,failed,unknown}=s.counts;
      check(s.definition_id==='bot_delivery'&&s.resource_key==='wecom-bot-notify'&&
        [sent,failed,unknown].every(v=>Number.isSafeInteger(v)&&v>=0)&&sent+failed+unknown<=2000&&
        Number.isSafeInteger(s.window_end)&&s.window_end%300000===0);
      if(s.observed_at>=a.issuedAt){
        result.window={end:s.window_end,received:p.received,sent,failed,unknown,
          current:Math.min(p.watermark,p.received)+p.ttl>now&&expiresAt>now};
      }
    }
    return result;
  }finally{db.close();}
}

export async function controlBot({action,instance,pem,testPem,grant,destination}){
  const source=join(file(instance,true),'resources-bot');
  const state=inspectBot(source,pem);
  if(action==='status')return state;
  check(['enroll','rotate','revoke'].includes(action));
  const first=action==='enroll', revoke=action==='revoke';
  check(first?state.state==='absent':['configured','expired'].includes(state.state));
  if(!revoke){
    const a=verifyApproval(grant,pem,'production',true),now=Date.now();
    check(now>=a.issuedAt&&now-a.issuedAt<900000&&a.expiresAt-a.issuedAt===30*86400000);
    const fields=x=>[x.collectorDigest,x.readerDigest,x.planRevision];
    const ids=fields(a);
    for(const [folder,environment,key] of [['resources-production','production',pem],['resources','test',testPem]]){
      const path=join(instance,folder,'activation.json');
      if(environment==='test'&&!lstatSync(path,{throwIfNoEntry:false}))continue;
      const other=verifyApproval(readPrivate(file(path)),key,environment);
      if(environment==='production')check(other.expiresAt>now);
      ids.push(...fields(other));
    }
    if(!first){
      const old=verifyApproval(readPrivate(file(join(source,'activation.json'))),pem,'production',true);
      check(a.planRevision===old.planRevision&&a.issuedAt>old.issuedAt);
      ids.push(old.collectorDigest,old.readerDigest);
    }
    check(new Set(ids).size===ids.length);
  }else check(!grant);
  if(!destination)return {validated:true};
  await stageBot({action,source:first?undefined:source,destination,pem,grant});
  const after=inspectBot(destination,pem);
  check(after.state===(revoke?'revoked':'configured'));
  return after;
}
