import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {readPrivate} from '../platform/private-file.mjs';
import {verifyApproval} from '../platform/activation.mjs';
import {PlatformRegistry} from '../platform/registry.mjs';
import {demand} from '../identity/policy.mjs';
import {safe} from './invite.mjs';

// A direct installation has separate reader and collector grants, and no
// invitation file. Even an expired signature can identify grants to revoke.
function binding(instance,businessId,environment,key){
  demand(['test','staging'].includes(environment)&&typeof businessId==='string'&&
    /^[a-z][a-z0-9_-]{0,63}$/.test(businessId),400,'invalid_test_scope');
  const dir=join(instance,environment+'-products',businessId,'resources');
  safe(dir,true);
  const approval=verifyApproval(readPrivate(join(dir,'activation.json')),key,environment);
  demand(approval.businessId===businessId,403,'invalid_activation');
  const database=join(dir,'platform.sqlite');
  safe(database);
  return {database,approval};
}

export function directStatus(instance,scope,key){
  const {database,approval}=binding(instance,scope.businessId,scope.environment,key);
  const {installationId,manifestSha256,issuedAt,expiresAt}=approval;
  const db=new DatabaseSync(database,{readOnly:true});
  try{
    db.exec('PRAGMA trusted_schema=OFF');
    const grants=db.prepare("SELECT role,token_hash FROM e033_roles WHERE installation=? AND role IN ('collector','reader')")
      .all(installationId);
    demand(grants.every(r=>r.token_hash===approval[r.role+'Digest']),403,'invalid_activation');
    return {state:'direct_installation',installationId,manifestSha256,issuedAt,expiresAt,
      collector:grants.some(r=>r.role==='collector'),reader:grants.some(r=>r.role==='reader')};
  }finally{db.close();}
}

export function revokeMetrics(instance,businessId,installationId,key,environment='test'){
  const {database,approval}=binding(instance,businessId,environment,key);
  demand(approval.installationId===installationId,403,'invalid_activation');
  const registry=new PlatformRegistry(database);
  try{
    for(const role of ['collector','reader'])registry.revoke(installationId,role);
    return {businessId,environment,installationId,revoked:true};
  }finally{registry.close();}
}
