// Offline, local data only. Does not load keys or create an active receipt.
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {readJson} from './input.mjs';
import {createProposal,validateProposal,matchReceipt} from './exchange.mjs';
import {validateBatch,matchBatchReceipt,BATCH_BYTES} from './batch.mjs';
import {pilotScope,pilotManifest,pilotLimit,reviewedTestManifest,checkEvidence} from './pilot-policy.mjs';

const path=name=>fileURLToPath(new URL('../../docs/integration/e039/'+name,import.meta.url));
const requireThat=(ok,reason)=>{if(!ok)throw Error(reason);};
function inspect([command,...args]){
  const proposal=createProposal('production','-',path('manifest.json'));
  const {manifest,sha256,report}=validateProposal(proposal);
  requireThat(sha256===pilotManifest,'pilot_digest_mismatch');
  const def=manifest.definitions[0],resource=manifest.resources[0];
  const out={...pilotScope,offline:true,grant:'unknown',reported:false,productionReady:false,
    revision:report.revision,manifestSha256:sha256,series:report.series,definitionId:def.id,
    intervalSeconds:def.interval_seconds,ttlSeconds:Math.max(180,3*def.interval_seconds),
    dailyPoints:report.dailyPoints,limit:pilotLimit,plannedRemaining:pilotLimit-report.dailyPoints};
  if(command==='compare'&&args.length===1){
    const test=validateProposal(createProposal('test','-',args[0]));
    requireThat(test.sha256===reviewedTestManifest,'test_digest_mismatch');
    requireThat(isDeepStrictEqual(def,test.manifest.definitions.find(d=>d.id===def.id))&&
      isDeepStrictEqual(resource,test.manifest.resources.find(r=>r.key===resource.key)),'definition_mismatch');
    return {...out,testRevision:test.manifest.revision,definition:'matched'};
  }
  let plan,file,ack;
  if(command==='rehearse'&&args.length<=1){
    plan='0'.repeat(64);
    file=args[0]??path('batch.example.json');
  } else if(command==='check'&&[2,3].includes(args.length)){
    const receipt=readJson(args[0],4096).value;
    const result=matchReceipt(proposal,receipt);
    requireThat(result.state==='active'&&result.plan_revision!=='0'.repeat(64),'inactive_plan');
    plan=result.plan_revision;
    file=args[1];
    ack=args[2];
  } else throw Error('usage');
  const batch=readJson(file,BATCH_BYTES).value;
  validateBatch(manifest,plan,batch);
  checkEvidence(batch);
  if(ack)matchBatchReceipt(batch,readJson(ack,4096).value);
  return {...out,simulated:command==='rehearse',events:batch.events.length,authenticity:'not_checked',
    batchReceipt:ack?'matched':'not_checked'};
}
try{console.log(JSON.stringify(inspect(process.argv.slice(2))));}
catch(e){
  const code=/^[a-z_]{2,64}$/.test(e.message)?e.message:'invalid_input';
  console.error(JSON.stringify({valid:false,code,reported:false}));
  process.exitCode=1;
}
