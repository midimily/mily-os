// Each successor is approved by the offline owner for exactly one signed
// invitation. Only the digest of an optional replacement key enters this store.
import {verify} from 'node:crypto';
import {exact} from '../collector/application-protocol.mjs';
import {digest} from '../platform/activation.mjs';
import {Grants} from '../platform/grants.mjs';
import {demand} from '../identity/policy.mjs';

export const day=86400000;
export const audience='mily-os/invitation-renewal/v1';
export const encode=value=>Buffer.from(JSON.stringify(value));
const hash=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);

export function readTerms(db,payload,key){
  const {issuedAt,expiresAt,collectorDigest}=payload;
  let term={generation:1,keyGeneration:1,issuedAt,expiresAt,collectorDigest,id:digest(encode(payload))};
  let pending=null;
  // Older local installations still support inspection and withdrawal.
  if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='invite_renewals'").get())
    return {term,pending};
  for(const row of db.prepare('SELECT * FROM invite_renewals ORDER BY generation LIMIT 30').all()){
    const r=JSON.parse(row.record);
    demand(!pending&&exact(r,['audience','previous','generation','issuedAt','expiresAt','collectorDigest','nonce'])&&
      r.audience===audience&&r.previous===term.id&&r.generation===row.generation&&r.generation===term.generation+1&&
      r.generation<=30&&Number.isSafeInteger(r.issuedAt)&&r.issuedAt>=term.issuedAt&&r.issuedAt<term.expiresAt&&
      r.expiresAt===term.expiresAt+day&&hash(r.collectorDigest)&&hash(r.nonce)&&
      verify(null,encode(r),key,Buffer.from(row.signature,'base64')),503,'invalid_renewal');
    const rotate=r.collectorDigest!==term.collectorDigest;
    const next={id:digest(encode(r)),generation:r.generation,keyGeneration:term.keyGeneration+Number(rotate),
      issuedAt:r.issuedAt,expiresAt:r.expiresAt,collectorDigest:r.collectorDigest};
    if(row.activated===null)pending=next;
    else{
      demand(row.activated>=r.issuedAt&&row.activated<term.expiresAt,503,'invalid_renewal_time');
      term=next;
    }
  }
  return {term,pending};
}

export function publicRenewal(term,pending){
  if(!pending)return null;
  return {id:pending.id,generation:pending.generation,expiresAt:pending.expiresAt,
    rotate:term.collectorDigest!==pending.collectorDigest};
}

export function requireReaders(db,{businessId,environment,subject,reviewer}){
  for(const account of [subject,reviewer])demand(db.prepare(`SELECT 1 FROM grants JOIN users USING(subject)
    WHERE business_id=? AND environment=? AND subject=? AND enabled=1 AND sync_pending=0`)
    .get(businessId,environment,account),409,'reader_not_authorized');
}

export function checkLifetime(db,payload,term,until){
  const id=payload.spec.installationId;
  const grants=new Grants(db,Date.now);
  for(const role of ['publisher','reviewer','reader','collector']){
    const last=grants.history(id,role)[0];
    demand(grants.current(id,role)&&last.expires>=until&&
      last.generation===(role==='collector'?term.keyGeneration:1),409,'grant_unavailable');
  }
  return grants;
}

// The online transition runs synchronously inside the scoped operator lock.
// The activation record and the collector verifier change in one transaction.
export function decideRenewal({db,key,invite,control,id,apply,available,actor}){
  const {payload,term,current}=invite;
  const {installationId}=payload.spec;
  db.exec('BEGIN IMMEDIATE');
  try{
    const {term:stored,pending}=readTerms(db,payload,key);
    demand(stored.id===term.id&&pending&&id===pending.id&&current(),409,'stale_renewal');
    if(apply){
      requireReaders(control,payload.spec);
      const grants=checkLifetime(db,payload,term,pending.expiresAt);
      if(term.collectorDigest!==pending.collectorDigest){
        demand(available(pending.collectorDigest),409,'test_binding_conflict');
        const policy=JSON.parse(db.prepare('SELECT policy FROM e033_scopes WHERE installation=?').get(installationId).policy);
        demand(policy.installationId===installationId&&policy.businessId===payload.spec.businessId&&
          policy.environment===payload.spec.environment,409,'invalid_scope');
        grants.issue(policy,'collector',{generation:term.keyGeneration},'rotate',pending.collectorDigest);
      }
      const now=Date.now();
      demand(now>=pending.issuedAt&&now<term.expiresAt&&current(),409,'invitation_inactive');
      demand(db.prepare('UPDATE invite_renewals SET activated=?,actor=? WHERE generation=? AND activated IS NULL')
        .run(now,actor,pending.generation).changes===1,409,'stale_renewal');
    }else{
      demand(db.prepare('DELETE FROM invite_renewals WHERE generation=? AND activated IS NULL')
        .run(pending.generation).changes===1,409,'stale_renewal');
    }
    db.exec('COMMIT');
    if(apply)Object.assign(term,pending);
    return term.collectorDigest;
  }finally{if(db.isTransaction)db.exec('ROLLBACK');}
}
