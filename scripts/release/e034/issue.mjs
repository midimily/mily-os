// Mac only. The bearer remains in a new private directory even if SSH is interrupted.
import {createPrivateKey,createPublicKey,randomBytes,sign} from 'node:crypto';
import {lstatSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {approvalBytes,digest} from '../../../p0/platform/activation.mjs';
import {claim} from '../../../deploy/e034/policy.mjs';

import {validateDraft,decisionBytes,isDigest,MAX_REQUEST} from '../../../tools/monitoring-kit/plan.mjs';
import {readJson} from '../../../tools/monitoring-kit/input.mjs';

process.umask(0o077);
const [home,dest,pin,draft,reviewId]=process.argv.slice(2);
if(process.stdout.isTTY||![5,7].includes(process.argv.length))throw Error('private_pipe_required');
const request=draft?readJson(draft,MAX_REQUEST).value:null;
if(draft&&(!request||!isDigest(reviewId)))throw Error('invalid_change');
const target=request?validateDraft(request):null;
const key=join(home,'owner.pem');
for(const path of [home,dest,key]){
  const st=lstatSync(path);
  if(realpathSync(path)!==path||st.uid!==process.getuid()||(st.mode&0o077)||
    !(path===key?st.isFile()&&st.nlink===1:st.isDirectory()))throw Error('unsafe_owner_path');
}
const signer=createPrivateKey(readFileSync(key));
if(signer.asymmetricKeyType!=='ed25519'||digest(createPublicKey(signer).export({type:'spki',format:'pem'}))!==pin)
  throw Error('operator_key_mismatch');
const reader=randomBytes(32).toString('hex'),token=randomBytes(32).toString('hex');
const approval=claim(Date.now(),reader,digest(token));
if(target)Object.assign(approval,{resources:target.resources,manifestSha256:target.next.sha256,planRevision:target.plan});
const signature=sign(null,approvalBytes(approval),signer).toString('base64');
const save=(name,value)=>writeFileSync(join(dest,name),value,{flag:'wx',mode:0o600,flush:true});
save('collector-token',token);
save('receipt.json',JSON.stringify({approval,signature},null,2)+'\n');
// Only the signed reader and the collector verifier go into the SSH pipe.
const grant={approval,signature,reader};
if(request){
  const proof=sign(null,decisionBytes(request,reviewId,approval),signer).toString('base64');
  save('decision.json',JSON.stringify({reviewId,requestId:request.id,proof}));
  process.stdout.write(JSON.stringify({request,reviewId,grant,proof}));
}else process.stdout.write(JSON.stringify(grant));
