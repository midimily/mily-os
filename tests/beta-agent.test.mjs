import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {agentArchive} from '../scripts/beta/kit.mjs';
import {reviewRequest} from '../scripts/beta/request.mjs';

function unpack(t){
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'mily-agent-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const bytes=agentArchive();
  execFileSync('python3',['-I','-B','-c',String.raw`
import io,sys,zipfile
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as z:
    for name in z.namelist():
        assert name.split('/')[0] in ['README.md','handoff.mjs','sdk','mily-monitoring-onboard','standard']
        assert not name.endswith(('.pem','.sqlite','/sender.mjs','/spool.mjs','/manage.mjs','/operator.mjs'))
    z.extractall(sys.argv[1])
`,dir],{input:bytes});
  return {dir,run:(...args)=>execFileSync(process.execPath,args,{cwd:dir,stdio:'pipe'})};
}

test('mily-os offline archive prepares only declarative, scope-bound requests for all three modes',t=>{
  const {dir,run}=unpack(t);
  for(const mode of ['host','business','both']){
    const starter=mode==='both'?'mily-monitoring-onboard/scripts/starter.mjs':'sdk/cli.mjs';
    run(starter,'init',mode,'trial-app','staging',mode);
    const result=JSON.parse(run('handoff.mjs',mode,mode+'.json'));
    assert.equal(result.reported,false);
    assert.throws(()=>run('handoff.mjs',mode,mode+'.json'));
    const request=reviewRequest(join(dir,mode+'.json'));
    assert.equal(request.summary.mode,mode);
    assert.equal(request.summary.registered,false);
    assert.equal(request.product.subject,'developer');
    assert.equal(Boolean(request.host),mode!=='business');
    assert.equal(Boolean(request.policy),mode!=='host');
    if(request.policy){
      assert.equal(request.policy.reviewer,'reviewer');
      assert.equal(request.policy.maxDailyPoints,1536);
      assert.equal(request.policy.manifestSha256,result.manifestSha256);
    }
  }
  assert.throws(()=>run('sdk/cli.mjs','init','host','trial-app','production','bad'));
});

test('mily-os rejects role injection, tampering, cross-project claims and production requests before registration',t=>{
  const {dir,run}=unpack(t);
  run('sdk/cli.mjs','init','both','trial-app','test','work');
  run('handoff.mjs','work','request.json');
  const request=JSON.parse(readFileSync(join(dir,'request.json')));
  for(const mutate of [
    p=>p.subject='manager',p=>p.host.businessId='other',p=>p.project.environment='production',
    p=>p.proposal.environment='staging',p=>p.proposal.manifest_json+=' ',p=>p.project.mode='host',
    p=>p.host.id='../token',p=>p.proposal.samples[0].credentials='redacted',p=>p.proposal=null
  ]){
    const file=join(dir,'bad.json'),copy=structuredClone(request);
    mutate(copy);
    writeFileSync(file,JSON.stringify(copy));
    assert.throws(()=>reviewRequest(file));
  }
});
