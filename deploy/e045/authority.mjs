// Mac maintenance only. Never part of the receiver. Renew both roles while retaining the plan ID.
import {createPublicKey,randomBytes,sign,verify} from 'node:crypto';
import {approvalBytes,digest,verifyApproval} from '../../p0/platform/activation.mjs';
import {pilotScope,pilotManifest,pilotAudience} from '../../p0/platform/production.mjs';
import {matchReceipt} from '../../tools/monitoring-kit/exchange.mjs';

const fresh=()=>randomBytes(32).toString('hex');
function require(ok){if(!ok)throw Error('production_owner_refused');}

export function verifyReceipt({grant,token,pem}){
  require(grant&&Object.keys(grant).sort().join()==='approval,signature'&&typeof grant.signature==='string');
  const a=grant.approval,sig=Buffer.from(grant.signature,'base64');
  require(sig.length===64&&sig.toString('base64')===grant.signature&&
    verify(null,approvalBytes(a,'production'),createPublicKey(pem),sig));
  require(typeof token==='string'&&/^[a-f0-9]{64}$/.test(token)&&digest(token)===a.collectorDigest);
  return a;
}

export const firstWindowMs=30*60*1000;

export function issueProduction({key,pem,testPem,previous,now=Date.now(),firstWindow=false}){
  require(typeof firstWindow==='boolean'&&(!firstWindow||previous==null));
  const pub=createPublicKey(pem);
  require(pub.asymmetricKeyType==='ed25519'&&!pub.equals(createPublicKey(testPem))&&pub.equals(createPublicKey(key)));
  const old=previous&&verifyReceipt({...previous,pem});
  require(!old||now>old.issuedAt);
  const token=fresh(),reader=fresh();
  const approval={format:1,audience:pilotAudience,...pilotScope,subject:'operator',resources:['wechat-execution'],
    manifestSha256:pilotManifest,planRevision:old?.planRevision??fresh(),collectorDigest:digest(token),
    readerDigest:digest(reader),issuedAt:now,expiresAt:now+(firstWindow?firstWindowMs:30*86400000)};
  const signature=sign(null,approvalBytes(approval,'production'),key).toString('base64');
  const grant={approval,signature},activation={...grant,reader};
  verifyApproval(activation,pem,'production');
  return {activation,grant,token};
}

export function confirmProduction(receipt,pem,proposal,active,now=Date.now()){
  const a=verifyReceipt({...receipt,pem});
  require(Number.isSafeInteger(now)&&a.issuedAt<=now&&now<a.expiresAt&&
    matchReceipt(proposal,active).state==='active'&&active.plan_revision===a.planRevision&&
    active.environment==='production'&&active.revision==='1.0.0'&&active.manifest_sha256===pilotManifest);
  return {environment:'production',revision:'1.0.0',expiresAt:a.expiresAt,
    grantSha256:digest(JSON.stringify(receipt.grant)+'\n'),authenticatedPlan:true,reported:false};
}
