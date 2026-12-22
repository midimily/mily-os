// Verified public key only. Keep token and signed receipt in separate private files.
import {createHash,createPublicKey,verify} from 'node:crypto';
import {botScope,botManifest} from './bot-source.mjs';
const verifier='172c2adc4cbbf732bb8661c06f9ea0e9331dd581bf436ee4e570e1cf82f05d77';
const sha=x=>createHash('sha256').update(x).digest('hex');
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const check=ok=>{if(!ok)throw Error('invalid_bot_approval');};
const fields=['format','audience','businessId','environment','installationId','subject','resources',
  'manifestSha256','planRevision','collectorDigest','readerDigest','issuedAt','expiresAt'];
export function verifyBotGrant({grant,token,pem,now=Date.now()}){
  check(sha(pem)===verifier&&hex(token)&&grant&&Object.keys(grant).sort().join()==='approval,signature');
  const a=grant.approval;
  check(a&&Object.keys(a).length===fields.length&&fields.every(k=>Object.hasOwn(a,k))&&
    a.format===1&&a.audience==='mily-os/resource-production/e049'&&a.subject==='operator'&&
    Object.entries(botScope).every(([k,v])=>a[k]===v)&&a.manifestSha256===botManifest&&
    Array.isArray(a.resources)&&a.resources.length===1&&a.resources[0]==='wecom-bot-notify'&&
    hex(a.planRevision)&&hex(a.readerDigest)&&a.collectorDigest===sha(token)&&
    new Set([a.planRevision,a.readerDigest,a.collectorDigest]).size===3&&
    Number.isSafeInteger(a.expiresAt)&&Number.isSafeInteger(a.issuedAt)&&
    a.issuedAt<=now&&now<a.expiresAt&&a.expiresAt-a.issuedAt<=30*86400000);
  const sig=Buffer.from(grant.signature,'base64');
  check(sig.length===64&&sig.toString('base64')===grant.signature&&verify(null,
    Buffer.from(JSON.stringify(Object.fromEntries(fields.map(k=>[k,a[k]])))),createPublicKey(pem),sig));
  return Object.freeze({...botScope,token,plan:a.planRevision,manifestSha256:botManifest,
    issuedAt:a.issuedAt,expiresAt:a.expiresAt});
}
