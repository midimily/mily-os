import {fileURLToPath} from 'node:url';
import {review,compare} from './tools/monitoring-kit/review.mjs';
import {createProposal,validateProposal} from './tools/monitoring-kit/exchange.mjs';
import {createTestReporter} from './reporter.mjs';

if(process.argv.length>3) throw Error('Usage: node verify.mjs [previous-manifest.json]');
const base=process.argv[2]??'-';
const path=fileURLToPath(new URL('./manifest.json',import.meta.url));
const proposal=createProposal('test',base,path);
const {manifest,report}=validateProposal(proposal);
// This receipt is deliberately synthetic and never exported as an authorization.
const active={format:1,project_key:manifest.project_key,environment:'test',revision:manifest.revision,
  manifest_sha256:proposal.manifest_sha256,base_sha256:proposal.base_sha256,state:'active',
  plan_revision:'a'.repeat(64),reason:null};
const prepare=createTestReporter(proposal,active);
const samples=manifest.definitions.map((d,i)=>({id:d.id,sample:proposal.samples[i]}));
// Check bindings individually. Real senders still have to split combined batches to fit.
for(const [i,item] of samples.entries()) {
  const packet=prepare('b'.repeat(32),i+1,[item]);
  packet.match({status:'stored',plan_revision:active.plan_revision,stream_id:'b'.repeat(32),sequence:i+1});
}
console.log(JSON.stringify({environment:'test',mode:'synthetic',reported:false,authorization:'not_checked',
  ...report,changes:base==='-'?null:compare(review(base),{manifest,report})}));
