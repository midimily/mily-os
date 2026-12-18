// Ephemeral lab authority. No key from the development or deployment machine.
import {generateKeyPairSync,sign} from 'node:crypto';
import {approvalBytes,digest} from '../../../p0/platform/activation.mjs';

export function authority() {
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  return {
    pem:publicKey.export({type:'spki',format:'pem'}),
    issue({scope,keys,subject,resources,plan,now=Date.now()}) {
      const approval={format:1,audience:'mily-os/resource-test/v1',...scope,subject,resources,
        planRevision:plan.plan_revision,manifestSha256:plan.manifest_sha256,
        readerDigest:digest(keys.reader),collectorDigest:digest(keys.collector),
        issuedAt:now-60000,expiresAt:now+86400000};
      return {approval,signature:sign(null,approvalBytes(approval),privateKey).toString('base64'),reader:keys.reader};
    }
  };
}
