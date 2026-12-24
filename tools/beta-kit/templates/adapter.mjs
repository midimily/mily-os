// A sample mapping for a separate worker consuming an already aggregated summary.
// Never call the sender from a user transaction. Adapt these aliases to your definitions.
import {validateSample,requireThat} from './vendor/tools/beta-kit/sdk.mjs';
import {exact} from './vendor/p0/collector/application-protocol.mjs';

export function observation(definition,aggregate){
  const d=definition;
  let sample;
  if(d.template==='task.v1'){
    requireThat(exact(aggregate,['at','heartbeat','success','backlog','oldestSeconds']),'invalid_source');
    sample={schema_version:1,task_key:d.resource,observed_at:aggregate.at,
      last_heartbeat_at:aggregate.heartbeat,last_success_at:aggregate.success,
      backlog:aggregate.backlog,oldest_pending_age_seconds:aggregate.oldestSeconds};
  }else{
    requireThat(exact(aggregate,['at','start','end','counts','dimensions']),'invalid_source');
    sample={schema_version:1,definition_id:d.id,definition_version:d.version,resource_key:d.resource,
      observed_at:aggregate.at,window_start:aggregate.start,window_end:aggregate.end,
      dimensions:structuredClone(aggregate.dimensions),counts:structuredClone(aggregate.counts)};
  }
  validateSample(d,sample);
  return {id:d.id,sample};
}
