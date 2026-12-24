// Runs from the unpacked offline agent archive. Only validated, declarative data leaves the project.
import {resolve,join} from 'node:path';
import {writeFileSync} from 'node:fs';
import {inspect} from './sdk/vendor/tools/beta-kit/project.mjs';
import {readJson} from './sdk/vendor/tools/monitoring-kit/input.mjs';
import {createProposal,requireThat,scope} from './sdk/vendor/tools/beta-kit/sdk.mjs';

try{
  requireThat(process.argv.length===4,'usage');
  const dir=resolve(process.argv[2]);
  const {scope:project,host,business}=inspect(dir);
  const {project_key,environment}=scope(project.project_key,project.environment);
  const proposal=business?createProposal(environment,'-',join(dir,'manifest.json')):null;
  requireThat(!proposal||proposal.manifest_sha256===business.sha256,'manifest_changed');
  const id=host?readJson(join(dir,'host.example.json')).value.id:null;
  requireThat(!host||typeof id==='string'&&/^[a-z][a-z0-9_-]{0,63}$/.test(id),'invalid_installation');
  const request={format:1,project,host:id?{id,businessId:project_key,environment,ttlMs:180000}:null,proposal};
  writeFileSync(resolve(process.argv[3]),JSON.stringify(request,null,2)+'\n',{mode:0o600,flag:'wx'});
  console.log(JSON.stringify({project,reported:false,authorization:'not_checked',series:business?.series,
    dailyPoints:business?.dailyPoints,manifestSha256:business?.sha256}));
}catch(error){
  console.error(error.code==='EEXIST'?'申请文件已存在，请使用新路径。':
    '生成失败，请运行 node sdk/cli.mjs check DIR 后使用 node handoff.mjs DIR NEW_FILE');
  process.exitCode=1;
}
