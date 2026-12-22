// Offline owner operation only. No network, activation switch or printing of credentials.
import {createPublicKey,randomBytes,sign} from 'node:crypto';
import {approvalBytes,digest,verifyApproval} from '../../../p0/platform/activation.mjs';
import {botScope,botManifest} from '../../../tools/monitoring-kit/bot-source.mjs';
import {botAudience} from '../../../p0/platform/production.mjs';

const fresh=()=>randomBytes(32).toString('hex');
export function issueBot({key,pem,testPem,previous,now=Date.now()}){
  const pub=createPublicKey(pem);
  if(pub.asymmetricKeyType!=='ed25519'||!pub.equals(createPublicKey(key))||pub.equals(createPublicKey(testPem)))
    throw Error('wrong_production_issuer');
  const old=previous&&verifyApproval(previous,pem,'production',true);
  if(old&&old.issuedAt>=now)throw Error('clock_regression');
  const token=fresh(),reader=fresh();
  const approval={format:1,audience:botAudience,...botScope,subject:'operator',resources:['wecom-bot-notify'],
    manifestSha256:botManifest,planRevision:old?.planRevision??fresh(),collectorDigest:digest(token),readerDigest:digest(reader),
    issuedAt:now,expiresAt:now+30*86400000};
  const signature=sign(null,approvalBytes(approval,'production',true),key).toString('base64');
  const grant={approval,signature},activation={...grant,reader};
  verifyApproval(activation,pem,'production',true);
  return {activation,grant,token};
}
