// Local owner-side projection only. No network, signing or automatic issuance.
import {createPublicKey} from 'node:crypto';
import {digest,verifyApproval} from '../../p0/platform/activation.mjs';
import {pilotScope,pilotManifest} from '../../p0/platform/production.mjs';

// Only project a verified production grant after checking the exact installed plan.
// B keeps its reader. The two digests inside the signed object are not credentials.
export function senderEnvelope({activation,collector,pem,testPem,active,now=Date.now()}) {
  if(createPublicKey(pem).equals(createPublicKey(testPem)))throw Error('shared_issuer');
  const approval=verifyApproval(activation,pem,'production');
  if(!Number.isSafeInteger(now)||now<approval.issuedAt||now>=approval.expiresAt||
    typeof collector!=='string'||!/^[0-9a-f]{64}$/.test(collector)||digest(collector)!==approval.collectorDigest)
    throw Error('invalid_collector_binding');
  const expected={format:1,project_key:pilotScope.businessId,environment:pilotScope.environment,
    revision:'1.0.0',state:'active',manifest_sha256:pilotManifest,base_sha256:null,
    plan_revision:approval.planRevision,reason:null};
  if(!active||typeof active!=='object'||Object.keys(active).length!==Object.keys(expected).length||
    Object.entries(expected).some(([k,v])=>!Object.hasOwn(active,k)||active[k]!==v))
    throw Error('production_plan_mismatch');
  const grant=JSON.stringify({approval,signature:activation.signature})+'\n';
  return Object.freeze({grant,collector,grantSha256:digest(grant)});
}
