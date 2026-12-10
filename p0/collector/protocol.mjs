import {demand} from '../identity/policy.mjs';
export const metricNames=['cpu','memory','disk','inode','uptime'];
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
export function validateSample(s){
 demand(exact(s,['schema_version','stream_id','sequence','observed_at','values'])&&s.schema_version===1&&typeof s.stream_id==='string'&&/^[a-f0-9]{32}$/.test(s.stream_id)&&Number.isSafeInteger(s.sequence)&&s.sequence>=1&&Number.isSafeInteger(s.observed_at)&&s.observed_at>=0,400,'invalid_host_sample');
 demand(exact(s.values,metricNames),400,'invalid_host_sample');
 for(const name of metricNames){const v=s.values[name];demand(v===null||(typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=(name==='uptime'?Number.MAX_SAFE_INTEGER:1)),400,'invalid_host_value')}
 return {schema_version:1,stream_id:s.stream_id,sequence:s.sequence,observed_at:s.observed_at,values:Object.fromEntries(metricNames.map(k=>[k,s.values[k]]))};
}
