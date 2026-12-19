import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {validateManifest,validateSample} from '../assets/runtime/tools/monitoring-kit/contract.mjs';
import files from '../assets/runtime.json' with {type:'json'};

const [project,destination]=process.argv.slice(2);
if(process.argv.length!==4 || !destination) throw Error('Usage: node scripts/starter.mjs PROJECT_KEY NEW_DIRECTORY');
const base={version:'1.0.0',resource:'delivery-job',count_unit:'delivery',dimensions:{},data_class:'operational_aggregate'};
const manifest={manifest_version:1,project_key:project,revision:'1.0.0',owner:'project-maintainers',
  resources:[{key:base.resource,kind:'task',feature:'delivery',applies_when:'delivery_enabled'}],
  definitions:[
    {...base,id:'delivery_job',template:'task.v1',source_alias:'job_summary',interval_seconds:60,
      display_name:'投递任务',sample:'job.sample.json'},
    {...base,id:'delivery_ratio',template:'ratio.v1',source_alias:'job_windows',interval_seconds:900,
      display_name:'投递率',sample:'ratio.sample.json',window_seconds:900,numerator:'sent',denominator:['sent','failed','unknown']}
  ]};
const now=1797469200000;
const samples=[
  {schema_version:1,task_key:base.resource,observed_at:now,last_heartbeat_at:now,last_success_at:null,
    backlog:null,oldest_pending_age_seconds:null},
  {schema_version:1,definition_id:'delivery_ratio',definition_version:base.version,resource_key:base.resource,
    dimensions:{},observed_at:now,window_start:now-900000,window_end:now,counts:{sent:0,failed:0,unknown:0}}
];
validateManifest(manifest);
manifest.definitions.forEach((d,i)=>validateSample(d,samples[i]));
const source=fileURLToPath(new URL('../assets/',import.meta.url));
const out=resolve(destination);
const filesToWrite=new Map();
for(const name of files) {
  if(!/^(tools\/monitoring-kit\/(schema\/)?|p0\/(identity|collector)\/)[a-z0-9.-]+\.(mjs|json)$/.test(name))
    throw Error('invalid_runtime_name');
  filesToWrite.set(name,readFileSync(join(source,'runtime',name)));
}
for(const name of ['reporter.mjs','reporter.test.mjs','verify.mjs']) filesToWrite.set(name,readFileSync(join(source,name)));
const json=(name,value)=>filesToWrite.set(name,JSON.stringify(value,null,2)+'\n');
json('project.json',{project_key:project});
json('manifest.json',manifest);
manifest.definitions.forEach((d,i)=>json(d.sample,samples[i]));
// Refuse any existing destination, including symlinks. Never edit application files.
mkdirSync(out,{mode:0o700});
for(const [name,content] of filesToWrite) {
  const target=join(out,name);
  mkdirSync(dirname(target),{recursive:true,mode:0o700});
  writeFileSync(target,content,{flag:'wx',mode:0o600});
}
console.log(JSON.stringify({mode:'synthetic',files:filesToWrite.size,reported:false}));
