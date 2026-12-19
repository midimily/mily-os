// Pure v2 test encoder. The host must separately authenticate the active plan
// and the batch ACK. This module never obtains a credential or sends anything.
import project from './project.json' with {type:'json'};
import {matchReceipt,validateProposal} from './tools/monitoring-kit/exchange.mjs';
import {validateBatch,matchBatchReceipt} from './tools/monitoring-kit/batch.mjs';

export function createTestReporter(proposal,receipt) {
  const {manifest,environment}=validateProposal(proposal);
  if(manifest.project_key!==project.project_key || environment!=='test') throw Error('unexpected_scope');
  const plan=matchReceipt(proposal,receipt);
  if(plan.state!=='active') throw Error('inactive_plan');
  const definitions=new Map(manifest.definitions.map(d=>[d.id,d]));
  return function prepare(streamId,sequence,observations) {
    if(!Array.isArray(observations)||!observations.length||observations.length>32) throw Error('invalid_observations');
    const events=observations.map(({id,sample})=>{
      const d=definitions.get(id);
      if(!d) throw Error('undeclared_definition');
      return {definition_id:d.id,definition_version:d.version,resource_key:d.resource,sample:structuredClone(sample)};
    });
    const batch={schema_version:2,plan_revision:plan.plan_revision,stream_id:streamId,sequence,events};
    validateBatch(manifest,plan.plan_revision,batch);
    const body=JSON.stringify(batch);
    return Object.freeze({body,authenticity:'not_checked',match(ack){
      matchBatchReceipt(batch,ack);
      return ack.status;
    }});
  };
}
