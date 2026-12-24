import {existsSync,lstatSync,mkdirSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {exact} from '../../p0/collector/application-protocol.mjs';
import {readJson} from '../monitoring-kit/input.mjs';
import {validateProposal} from '../monitoring-kit/exchange.mjs';
import {createProposal,hostPacket,id,requireThat,scope,sha,timeline,validateHost,version,receiver} from './sdk.mjs';
import {simulate} from './simulate.mjs';

const modes=['host','business','both'];
const offline={mode:'offline',version,receiver,authorization:'not_checked',reported:false,health:'unknown'};
const json=value=>JSON.stringify(value,null,2)+'\n';

function projectSpec(mode,project,environment){
  requireThat(modes.includes(mode),'invalid_mode');
  return {...scope(project,environment),mode,version,receiver};
}
export function init(assets,mode,project,environment,destination){
  const spec=projectSpec(mode,project,environment);
  const output=resolve(destination),templates=join(assets,'templates');
  requireThat(realpathSync(dirname(output))===dirname(output),'unsafe_destination');
  requireThat(!lstatSync(output,{throwIfNoEntry:false}),'destination_exists');
  const files=new Map([['project.json',json(spec)]]);
  function include(from,to){
    const path=join(assets,from);
    requireThat(realpathSync(path)===path&&lstatSync(path).isFile(),'invalid_template');
    files.set(to,readFileSync(path));
  }
  // Only the signed offline library inventory is copied. Do not inspect the target repo.
  for(const name of readJson(join(assets,'library.json')).value){
    requireThat(/^(?:tools\/(?:monitoring-kit|beta-kit)|p0\/(?:platform|identity|collector))\/(?:schema\/)?[a-z0-9.-]+\.(mjs|json)$/.test(name),'invalid_library');
    include('vendor/'+name,'vendor/'+name);
  }
  for(const name of ['verify.mjs','README.md','monitoring.test.mjs'])include('templates/'+name,name);
  if(mode!=='business'){
    const installation=project.slice(0,36)+'-'+environment+'-'+sha(project).slice(0,8);
    files.set('host.example.json',json({id:installation,businessId:project,environment,ttlMs:180000}));
    include('templates/host.json','host.sample.json');
  }
  if(mode!=='host'){
    const manifest=readJson(join(templates,'manifest.json')).value;
    manifest.project_key=project;
    files.set('manifest.json',json(manifest));
    for(const name of ['job.sample.json','ratio.sample.json','adapter.mjs','adapter.test.mjs'])include('templates/'+name,name);
  }
  mkdirSync(output,{mode:0o700});
  try{
    for(const [name,bytes] of files){
      const target=join(output,name);
      mkdirSync(dirname(target),{mode:0o700,recursive:true});
      writeFileSync(target,bytes,{mode:0o600,flag:'wx'});
    }
    return {...offline,created:true,scope:spec,files:[...files.keys()]};
  }catch(error){rmSync(output,{recursive:true,force:true});throw error;}
}

export function inspect(directory,baselines=[]){
  const path=name=>join(directory,name);
  const p=readJson(path('project.json')).value;
  requireThat(exact(p,['mode','project_key','environment','version','receiver'])&&p.version===version&&p.receiver===receiver,'incompatible_project');
  projectSpec(p.mode,p.project_key,p.environment);
  const result={...offline,scope:p,baseline:baselines.length?'local_unverified':'none',
    gaps:['source_ownership','reviewer_approval','installation','readback'],next:'product_maintainer'};
  const proposal=p.mode==='host'?null:createProposal(p.environment,'-',path('manifest.json'));
  if(proposal){
    const {manifest,report}=validateProposal(proposal);
    requireThat(p.project_key===manifest.project_key,'unexpected_scope');
    requireThat(manifest.resources.length<=32&&manifest.resources.every(r=>manifest.definitions.some(d=>d.resource===r.key)),'unbound_resource');
    requireThat(report.series<=256&&report.dailyPoints<=100000,'quota_exceeded');
    result.business={...report,changes:baselines.length?timeline([...baselines,path('manifest.json')]):[]};
    result.gaps.push('business_evidence','point_budget');
  }else requireThat(!baselines.length&&!existsSync(path('manifest.json')),'unexpected_manifest');
  const host=p.mode==='business'?null:readJson(path('host.sample.json')).value;
  if(p.mode!=='business'){
    const config=readJson(path('host.example.json')).value;
    requireThat(exact(config,['id','businessId','environment','ttlMs'])&&id(config.id)&&config.businessId===p.project_key&&
      config.environment===p.environment&&config.ttlMs===180000,'invalid_host_config');
    validateHost(host);
    result.host={ttlMs:config.ttlMs,metrics:5,estimatedReportsPerDay:1440,intervalSeconds:60};
    result.gaps.push('linux_permissions');
  }else requireThat(!existsSync(path('host.example.json'))&&!existsSync(path('host.sample.json')),'unexpected_host');
  const observed=proposal?.samples.map(s=>s.observed_at)??[];
  const now=Math.max(host?.observed_at??0,...observed);
  const sim=simulate({...p,proposal,expiresAt:now+864000000});
  try{
    const exercise=(kind,encoded)=>{
      requireThat(encoded.match(sim.accept(kind,encoded.body,now))==='stored','simulation_failed');
      requireThat(encoded.match(sim.accept(kind,encoded.body,now))==='duplicate','simulation_failed');
    };
    if(host)exercise('host',hostPacket(host.stream_id,host.sequence,host));
    if(proposal){
      const {definitions}=JSON.parse(proposal.manifest_json);
      definitions.forEach((d,i)=>exercise('business',sim.prepare('b'.repeat(32),i+1,[{id:d.id,sample:proposal.samples[i]}],now)));
    }
    const {coverage,points,host:state}=sim.read(now);
    result.simulation={asOf:'fixture_clock',host:host?state:null,business:coverage,points,duplicateCharged:false};
    return result;
  } finally{sim.close();}
}
const hints={
  destination_exists:'请保留已有目录，使用新的同级目录生成候选并比较差异。',
  invalid_template:'仅支持 task.v1 和 ratio.v1，请核对 definitions 的 template。',
  invalid_task_fields:'任务摘要仅接受约定的七个字段，请移除明细和扩展字段。',
  invalid_ratio_window:'请核对 window_start、window_end、observed_at 和约定窗口时长。',
  invalid_count_unit:'请从清单 Schema 的 unit 枚举选择统计单位。',
  invalid_scope:'确认产品短名和 test 或 staging 环境。',
  invalid_task_clock:'确认任务成功时间和心跳时间不晚于观测时间。',
  invalid_ratio_counts:'核对分子、失败和未知计数，必须为非负整数。',
  major_version_required:'统计单位、窗口或分母改变时升级定义主版本。',
  duplicate_key:'同一对象的字段不可重复。',
  quota_exceeded:'减少序列或降低频率，按审批范围重新核算。',
  incompatible_project:'请核对工具包版本和接收端兼容标识。',
  usage:'使用 init MODE PROJECT ENV NEW_DIRECTORY、check DIRECTORY 或 diff OLD_MANIFEST NEW_MANIFEST。'
};
export function failure(error){
  const code=/^[a-z][a-z0-9_]{1,63}$/.test(error.message)?error.message:'input_unavailable';
  return {...offline,ok:false,error:code,sampleIndex:error.sampleIndex??null,
    hint:hints[code]??'请核对同版 Schema、范围与文件权限，保留上一版。'};
}
export function cli(assets,args){
  try{
    const [cmd,...values]=args;
    let report;
    if(cmd==='init'&&values.length===4)report=init(assets,...values);
    else if(cmd==='check'&&values.length>=1)report=inspect(resolve(values[0]),values.slice(1));
    else if(cmd==='diff'&&values.length>=2)report={...offline,changes:timeline(values)};
    else throw Error('usage');
    console.log(JSON.stringify({ok:true,...report}));
  }catch(e){console.error(JSON.stringify(failure(e)));process.exitCode=1;}
}
