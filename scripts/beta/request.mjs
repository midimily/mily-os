// Offline, data-only handoff. Neither roles, budgets nor local paths are accepted from the agent.
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {exact} from '../../p0/collector/application-protocol.mjs';
import {id,receiver,requireThat as check,scope,sha,version} from '../../tools/beta-kit/sdk.mjs';
import {readJson} from '../../tools/monitoring-kit/input.mjs';
import {validateProposal} from '../../tools/monitoring-kit/exchange.mjs';

export function reviewRequest(path){
  const {value:input,sha256}=readJson(resolve(path),2*1024*1024);
  check(exact(input,['format','project','host','proposal'])&&input.format===1,'invalid_request');
  const {project,host,proposal}=input;
  check(exact(project,['project_key','environment','mode','version','receiver'])&&
    project.version===version&&project.receiver===receiver,'incompatible_request');
  const {project_key:businessId,environment}=scope(project.project_key,project.environment);
  const mode=project.mode;
  check(['both','host','business'].includes(mode)&&(host===null)===(mode==='business')&&
    (proposal===null)===(mode==='host'),'invalid_mode');
  if(host!==null)check(exact(host,['id','businessId','environment','ttlMs'])&&id(host.id)&&
    host.businessId===businessId&&host.environment===environment&&host.ttlMs===180000,'invalid_host');
  const product={businessId,environment,name:businessId,subject:'developer',...(proposal?{reviewer:'reviewer'}:{})};
  const summary={sha256,businessId,environment,mode,version,receiver,host:host?.id??null,
    registered:false,invited:false,reported:false};
  if(mode==='host')return {product,host,summary};
  const {manifest,report,baseSha256,environment:env}=validateProposal(proposal);
  check(baseSha256===null&&env===environment&&manifest.project_key===businessId,'scope_mismatch');
  check(manifest.resources.length<=32&&manifest.resources.every(r=>manifest.definitions.some(d=>d.resource===r.key))
    &&report.series<=256&&report.dailyPoints<=100000&&Number(manifest.revision.split('.')[2])<=999952,'invalid_catalog_budget');
  const installationId=businessId.slice(0,36)+'-'+environment+'-m-'+sha(businessId).slice(0,8);
  check(host?.id!==installationId,'installation_conflict');
  const policy={businessId,environment,installationId,subject:'developer',reviewer:'reviewer',
    manifestSha256:report.sha256,maxSeries:report.series,maxDailyPoints:report.dailyPoints};
  const samples=manifest.definitions.map((d,i)=>{
    const bytes=JSON.stringify(proposal.samples[i]);
    check(Buffer.byteLength(bytes)<=4096,'sample_too_large');
    return [d.sample,bytes];
  });
  const metrics=manifest.definitions.map(({id,source_alias,template,interval_seconds})=>({id,source_alias,template,interval_seconds}));
  return {product,host,policy,manifest:proposal.manifest_json,samples,
    summary:{...summary,metrics,owner:manifest.owner,series:report.series,dailyPoints:report.dailyPoints,manifestSha256:report.sha256}};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{
    check(process.argv.length===3,'expected_request_json');
    console.log(JSON.stringify(reviewRequest(process.argv[2]).summary,null,2));
  }catch(error){
    console.error(/^[a-z_]+$/.test(error.message)?error.message:'invalid_request');
    process.exitCode=1;
  }
}
