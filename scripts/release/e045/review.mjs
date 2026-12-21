// Reproducible local review of one pinned submission, never a production approval.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {lstatSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {root,readJson,validatePlan,evidenceExists} from '../../lib/foundation.mjs';
import {digest} from '../../../p0/platform/activation.mjs';
import {pilotScope,pilotManifest,pilotLimit} from '../../../tools/monitoring-kit/pilot-policy.mjs';
import {localPhases} from './admission.mjs';
import {rehearse} from './lab.mjs';
import {candidatePin,debSha,revisedSha} from './peer.mjs';

process.umask(0o077);
const revised=process.argv[2]==='--receiver';
assert.equal(process.argv.length,revised?3:2);
const dir=mkdtempSync(join(realpathSync(tmpdir()),'e045-lab-'));
try{
  const {candidate,index,inventory,simulation}=await rehearse(dir,revised);
  const plan=readJson('config/phase-gates.json');
  assert.deepEqual(validatePlan(plan,evidenceExists),[]);
  const gates=plan.phases.slice(0,2).map(p=>({phase:p.id,total:p.tasks.length,
    passed:p.tasks.filter(t=>t.status==='passed').length}));
  const report={format:1,kind:'e045_peer_review',decision:'hold',...pilotScope,
    revision:'1.0.0',base_sha256:null,manifestSha256:pilotManifest,definitionId:'wechat_execution',
    resource:'wechat-execution',template:'task.v1',source:'wechat_execution_summary',
    intervalSeconds:300,ttlSeconds:900,eventsPerBatch:1,maxBytes:8192,
    dailyPoints:288,limit:pilotLimit,plannedRemaining:pilotLimit-288,
    origin:index.origin,planRoute:'/v2/plans/active',batchRoute:'/collector/v2/batches',
    sender:'viteai-e039_1.8.0-1_amd64',debSha256:debSha,senderSignatureVerified:true,
    reviewedRelease:index.releaseId,receiverSignatureVerified:true,receiverEnvironment:index.environment,
    senderOperatorSha256:index.operatorKey,senderPinnedToTest:true,productionCandidatePemSha256:candidatePin,
    requiredChange:'rebuild_sender_with_production_candidate',simulation,gates,
    pending:['sender_rebuild','production_receiver_release','live_source_and_performance',
      'capacity_and_recovery','bilateral_approval','field_grant_and_revocation'],
    productionV2:false,productionReady:false,grantsIssued:0,credentialsTransferred:false,
    vpsContacted:false,reported:false,productionHealth:'unknown'};
  if(revised)Object.assign(report,{
    kind:'e045_receiver_review',phaseChecks:localPhases(),inventory,receiverArchiveSha256:index.sha256,sender:'viteai-e039_1.8.1-1_amd64',debSha256:revisedSha,
    senderOperatorSha256:index.productionOperatorKey,senderPinnedToTest:false,
    receiverEnvironment:'dual',productionDefault:index.productionDefault,
    requiredChange:'field_review_before_separate_approval',
    pending:['phase_exits','receiver_installation','live_source_and_performance','capacity_and_recovery',
      'bilateral_approval','field_grant_and_revocation']});
  // Whitelist public content. Never archive the working directory or an owner directory.
  const contents={'review.json':JSON.stringify(report,null,2)+'\n','operator.pem':candidate.toString(),
    'HANDOFF.md':readFileSync(join(root,revised?'docs/integration/E045_RECEIVER_REVIEW.md':'docs/integration/E045_SENDER_REVIEW.md'),'utf8')};
  contents.SHA256SUMS=Object.entries(contents).map(([name,data])=>digest(data)+'  '+name+'\n').join('');
  const zip=execFileSync('python3',['-I','-B','-c',`
import io, json, sys, zipfile
data = json.load(sys.stdin)
assert set(data) == {"operator.pem","review.json","HANDOFF.md","SHA256SUMS"}
out = io.BytesIO()
with zipfile.ZipFile(out,"w") as z:
    for name, txt in data.items():
        z.writestr(zipfile.ZipInfo(name, (2026,12,21,0,0,0)), txt.encode("utf8"))
sys.stdout.buffer.write(out.getvalue())`],{input:JSON.stringify(contents),maxBuffer:65536,timeout:5000});
  const base=join(root,'artifacts'),folder=join(base,'e045-pilot');
  assert(realpathSync(base)===base);
  if(!lstatSync(folder,{throwIfNoEntry:false}))mkdirSync(folder,{mode:0o700});
  assert(realpathSync(folder)===folder&&lstatSync(folder).isDirectory());
  const sha256=digest(zip),file=join(folder,'mily-e045-review-'+sha256.slice(0,12)+'.zip');
  try {writeFileSync(file,zip,{flag:'wx',mode:0o600,flush:true});}
  catch(e){
    if(e.code!=='EEXIST')throw e;
    const stat=lstatSync(file);
    assert(stat.isFile()&&stat.nlink===1&&stat.size===zip.length&&digest(readFileSync(file))===sha256);
  }
  console.log(revised?'v1.8.1 和 E045-B 的独立生产公钥匹配，隔离回放通过。实装状态以 B 现场记录为准。本次未签发或交接凭据。':'隔离回放通过。v1.8 固定 E042 测试公钥，生产需重打包及独立审核。未签发、传输或启用。');
  console.log(JSON.stringify({file,sha256,candidatePin,decision:report.decision,gates,inventory,simulation,productionV2:false}));
  process.exitCode=2;
}finally{rmSync(dir,{recursive:true,force:true});}
