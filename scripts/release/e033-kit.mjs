// Portable development kit only. Never import project-supplied executable code or production state.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmodSync, copyFileSync, constants, lstatSync, mkdirSync, mkdtempSync,
        readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {root} from '../lib/foundation.mjs';

const pilot=process.argv[2]==='--pilot';
const plans=pilot||process.argv[2]==='--plans';
const diagnostics=plans||process.argv[2]==='--diagnostics';
const agents = diagnostics||process.argv[2]==='--agents';
const name = pilot?'mily-os-pilot-kit-e039':plans?'mily-os-agent-kit-e037':diagnostics?'mily-os-agent-kit-e036':agents ? 'mily-os-agent-kit-e035' : 'mily-os-monitoring-kit-e033';
const approved = [
  ...(pilot ? ['tools/monitoring-kit/pilot-policy.mjs','tools/monitoring-kit/pilot-cli.mjs',
    'docs/integration/E039_PILOT.md','docs/integration/e039/manifest.json',
    'docs/integration/e039/wechat-execution.sample.json','docs/integration/e039/batch.example.json'] : []),
  ...(plans ? ['tools/monitoring-kit/plan.mjs','tools/monitoring-kit/plan-cli.mjs',
    'docs/integration/E037_TEST_PLANS.md','docs/integration/examples/vite-ai.queue-demo.json',
    'docs/integration/examples/wechat-demo.sample.json'] : []),
  ...(diagnostics ? ['tools/monitoring-kit/forecast.mjs','docs/integration/E037_DYNAMIC_PLAN.md'] : []),
  ...(agents ? ['tools/monitoring-kit/agent.mjs','docs/integration/AGENT_REVIEW.md'] : []),
  'tools/monitoring-kit/cli.mjs','tools/monitoring-kit/contract.mjs',
  'tools/monitoring-kit/input.mjs','tools/monitoring-kit/review.mjs',
  'tools/monitoring-kit/exchange.mjs','tools/monitoring-kit/batch.mjs',
  ...['manifest','task','ratio'].map(t => 'tools/monitoring-kit/schema/'+t+'.v1.json'),
  'p0/collector/protocol.mjs','p0/collector/application-protocol.mjs','p0/identity/policy.mjs',
  'p0/collector/application-view.mjs','packages/monitoring-domain/src/health.ts',
  'docs/integration/E032_STANDARD.md','docs/integration/E033_STANDARD.md','docs/integration/E033_EXCHANGE.md',
  ...['notice-send-v2.sample','vite-ai.changed','vite-ai.retired','vite-ai.restored',
      'approval-notice.sample','notice-send.sample','vite-ai.base','vite-ai.manifest']
    .map(t => 'docs/integration/examples/'+t+'.json'),
  ...['test.active','batch','batch.receipt','host','host.receipt','application','application.receipt','application.plan']
    .map(t => 'docs/integration/wire/'+t+'.json')
];
const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const stage = mkdtempSync(join(tmpdir(),'mily-kit-'));
try {
  const dir = join(stage,name);
  const hashes = [];
  for (const entry of approved) {
    const input = resolve(root,entry);
    if (!lstatSync(input).isFile() || realpathSync(input) !== input) throw Error('Unsafe kit source');
    const guide=pilot?'E039_PILOT':plans?'E037_TEST_PLANS':diagnostics?'E037_DYNAMIC_PLAN':agents?'AGENT_REVIEW':'E033_STANDARD';
    const relative = entry === 'docs/integration/'+guide+'.md' ? 'README.md' : entry;
    const target = join(dir,relative);
    mkdirSync(dirname(target),{recursive:true});
    copyFileSync(input,target,constants.COPYFILE_EXCL);
    chmodSync(target,0o644);
    hashes.push(sha(target)+'  '+relative);
  }
  writeFileSync(join(dir,'SHA256SUMS'),hashes.join('\n')+'\n',{flag:'wx'});
  const cli = 'tools/monitoring-kit/cli.mjs';
  const examples = 'docs/integration/examples/', wire = 'docs/integration/wire/';
  const versions=['base','manifest','changed','retired','restored'].map(v=>examples+'vite-ai.'+v+'.json');
  const run=args=>execFileSync(process.execPath,[cli,...args],{cwd:dir,encoding:'utf8'});
  const proposal=join(stage,'test-change.json');
  writeFileSync(proposal,run(['change','test','-',versions[1]]),{flag:'wx'});
  const receipt=wire+'test.active.json';
  const plan=JSON.parse(readFileSync(join(dir,receipt))).plan_revision;
  const preview=JSON.parse(run(['preview-application',wire+'application.plan.json',wire+'application.json',
    '1797469200000','1797469200000']));
  if(!preview.valid||preview.coverage.fresh!==5||preview.applicationHealth!=='unknown')
    throw Error('Unexpected application preview');
  for (const args of [
    ['check',versions[1]],
    ...versions.slice(1).map((file,i)=>['diff',versions[i],file]),
    ['match',proposal,receipt],
    ['batch',versions[1],plan,wire+'batch.json',wire+'batch.receipt.json'],
    ...['application','host'].map(s=>['wire',s,wire+s+'.json',wire+s+'.receipt.json'])
  ]) {
    const output = run(args);
    if (JSON.parse(output).valid !== true) throw Error('Offline kit self-check failed');
  }
  if(agents) {
    const agent = args => execFileSync(process.execPath,['tools/monitoring-kit/agent.mjs',...args],{cwd:dir,encoding:'utf8'});
    for(const file of versions.slice(1,4)) {
      const offer=join(stage,'offer.json'),reply=join(stage,'reply.json');
      writeFileSync(offer,agent(['offer',file]));
      writeFileSync(reply,agent(['review',offer]));
      const report=JSON.parse(agent(['confirm',offer,reply,file]));
      if(report.correlation!=='matched'||report.activated||report.reported||
          report.decision!==(file===versions[1]?'matches_reference':'review_required'))
        throw Error('Offline agent review failed');
    }
  }
  if(diagnostics) {
    const run=args=>JSON.parse(execFileSync(process.execPath,['tools/monitoring-kit/forecast.mjs',...args],{cwd:dir}));
    if(run(['local',versions[1]]).remainingPoints!==464)throw Error('Baseline changed');
    const request=join(stage,'request.json'),response=join(stage,'response.json');
    writeFileSync(request,JSON.stringify(run(['draft',versions[2]])));
    writeFileSync(response,JSON.stringify(run(['inspect',request])));
    const report=run(['confirm',request,response,versions[2]]);
    if(report.correlation!=='matched'||report.decision!=='review_required'||report.activated)
      throw Error('Unexpected draft result');
  }
  if(plans) {
    const cmd=args=>JSON.parse(execFileSync(process.execPath,['tools/monitoring-kit/plan-cli.mjs',...args],{cwd:dir}));
    const previous='f1fff87d1df219d52e7bb71dacae6798d2b1034ed4e104611bef36d2486a9d1a';
    const demo=examples+'vite-ai.queue-demo.json',draft=join(stage,'draft.json'),reply=join(stage,'active.json');
    const q=cmd(['prepare',previous,versions[1],demo]);
    writeFileSync(draft,JSON.stringify(q));
    const result=cmd(['check',draft]);
    if(result.dailyPoints!==1824||result.remainingPoints!==176||result.activated||result.grant!=='unknown')
      throw Error('Unexpected plan preview');
    const active={format:1,project_key:q.project_key,environment:q.environment,base_sha256:q.proposal.base_sha256,
      manifest_sha256:result.manifest_sha256,revision:result.revision,state:'active',plan_revision:result.proposed_plan,reason:null};
    writeFileSync(reply,JSON.stringify({authenticatedPlan:true,reported:false,active}));
    const confirmed=cmd(['confirm',draft,reply,demo]);
    if(confirmed.receipt!=='matched'||confirmed.authenticity!=='not_checked'||confirmed.reported)
      throw Error('Invalid test plan correlation');
    writeFileSync(draft,JSON.stringify(cmd(['renew',result.proposed_plan,demo])));
    if(cmd(['confirm',draft,reply,demo]).plan_revision!==result.proposed_plan)throw Error('Renewal mismatch');
  }
  if(pilot) {
    const report=JSON.parse(execFileSync(process.execPath,['tools/monitoring-kit/pilot-cli.mjs','rehearse'],{cwd:dir}));
    if(!report.simulated||report.productionReady||report.reported||report.events!==1||report.dailyPoints!==288)
      throw Error('Unexpected E039 simulation');
  }
  const target = join(stage,name+'.tar.gz');
  execFileSync('python3',[resolve(root,'scripts/release/archive.py'),stage,name,target]);
  const digest = sha(target);
  const output = resolve(root,pilot?'artifacts/e039-pilot-kit':plans?'artifacts/e037-agent-kit':diagnostics?'artifacts/e036-agent-kit':agents?'artifacts/e035-agent-kit':'artifacts/e033-monitoring-kit');
  mkdirSync(output,{recursive:true});
  const archive = join(output,name+'-'+digest.slice(0,12)+'.tar.gz');
  try { copyFileSync(target, archive, constants.COPYFILE_EXCL); }
  catch (error) {
    if (error.code !== 'EEXIST' || !lstatSync(archive).isFile() || sha(archive) !== digest) throw error;
  }
  console.log(JSON.stringify({archive,sha256:digest,files:approved.length,offline:true,signed:false}));
} finally {
  rmSync(stage,{recursive:true,force:true});
}
