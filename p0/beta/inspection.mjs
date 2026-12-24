import {lstatSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {publicRenewal} from './renewal.mjs';
import {directStatus} from './direct.mjs';
import {hostStatus} from '../collector/host-pool.mjs';
import {readInvitation,safe} from './invite.mjs';
import {intakeStatus} from './intake.mjs';

export function invitation(instance,{businessId,environment},key){
  const dir=join(instance,environment+'-products',businessId,'resources');
  const has=name=>lstatSync(join(dir,name),{throwIfNoEntry:false});
  if(!lstatSync(dir,{throwIfNoEntry:false}))return {state:'not_invited'};
  safe(dir,true);
  if(has('withdrawn.json'))return {state:'withdrawn'};
  const prepared=!!has('prepared.json');
  if(!prepared&&!has('invite.json'))return has('activation.json')?directStatus(instance,{businessId,environment},key):{state:'unknown'};
  if(prepared&&has('invite.json'))return {state:'unknown'};
  const {payload,current,database,manifest,term,pending}=readInvitation(dir,key,businessId,environment,prepared);
  const {installationId,subject,reviewer,maxDailyPoints,maxSeries,manifestSha256}=payload.spec;
  const {expiresAt,generation,keyGeneration}=term;
  const metadata={installationId,expiresAt,subject,reviewer,maxDailyPoints,maxSeries,manifestSha256,
    metrics:manifest.definitions.map(d=>({id:d.id,name:d.display_name,interval:d.interval_seconds,source:d.source_alias}))};
  if(!current())return {state:expiresAt<=Date.now()?'expired':'unknown',expiresAt};
  if(prepared)return {state:'prepared',...metadata};
  const db=new DatabaseSync(database,{readOnly:true});
  try{
    db.exec('PRAGMA trusted_schema=OFF; BEGIN');
    const {paused}=db.prepare('SELECT paused FROM invite_control WHERE id=1').get();
    const revision=state=>db.prepare('SELECT revision FROM e033_changes WHERE installation=? AND state=?')
      .get(installationId,state)?.revision??null;
    const lastStoredAt=db.prepare(`SELECT received FROM e033_activity AS a JOIN e033_changes AS c
      ON a.installation=c.installation AND a.plan=c.plan WHERE c.installation=? AND c.state='active'`)
      .get(installationId)?.received??null;
    return {state:'invited',...metadata,generation,keyGeneration,renewal:publicRenewal(term,pending),
      publisherPaused:Boolean(paused),
      activeRevision:revision('active'),pendingRevision:revision('pending'),lastStoredAt};
  }finally{db.close();}
}

export function inspectProduct(instance,scope,key){
  const control=intakeStatus(instance,scope);
  let invite;
  try{invite=invitation(instance,scope,key);}catch{invite={state:'unknown'};}
  return {...control,hosts:hostStatus(instance,scope),invitation:invite};
}
