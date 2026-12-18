import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {root} from '../scripts/lib/foundation.mjs';
import {manifest,policy} from '../deploy/e034/policy.mjs';

const cli=join(root,'tools/monitoring-kit/agent.mjs');
const fixture=name=>join(root,'docs/integration/examples/vite-ai.'+name+'.json');
function run(...args){
  const {status,stdout,stderr}=spawnSync(process.execPath,[cli,...args],{encoding:'utf8'});
  assert.equal(status,0,stderr);
  return JSON.parse(stdout);
}
function rejects(code,...args) {
  const {status,stdout,stderr}=spawnSync(process.execPath,[cli,...args],{encoding:'utf8'});
  assert.equal(status,1);
  assert.equal(stdout,'');
  assert.deepEqual(JSON.parse(stderr),{offline:true,activated:false,reported:false,error:code});
}
function files(t){
  const dir=mkdtempSync(join(tmpdir(),'mily-review-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let id=0;
  return data=>{
    const file=join(dir,(++id)+'.json');
    writeFileSync(file,typeof data==='string'?data:JSON.stringify(data));
    return file;
  };
}

test('agents agree on fixed test pricing, with no samples, authority or activation',t=>{
  const put=files(t);
  const q=run('offer',fixture('manifest'));
  assert.equal(q.reference_sha256,manifest);
  assert(!JSON.stringify(q).includes('last_heartbeat_at'));
  const request=put(q),reply=run('review',request);
  assert.equal(reply.decision,'matches_reference');
  assert.equal(reply.dailyPoints,1536);
  assert.equal(reply.series,2);
  assert(reply.dailyPoints<=policy.maxDailyPoints && reply.series<=policy.maxSeries);
  assert.deepEqual(run('confirm',request,put(reply),fixture('manifest')),{...reply,correlation:'matched'});
  assert.deepEqual([reply.offline,reply.activated,reply.reported,reply.grant,reply.authenticity],
    [true,false,false,'unknown','not_checked']);
});
test('definition change and retirement produce separate human review reasons',t=>{
  const put=files(t);
  for(const [file,key,reason] of [['changed','changed','definition_major_changed'],['retired','removed','retirement_required']]){
    const request=put(run('offer',fixture(file)));
    const reply=run('review',request);
    assert.equal(reply.decision,'review_required');
    assert.deepEqual(reply.blockers,['fixed_manifest_only']);
    assert.deepEqual(reply.diff[key],['notice_send']);
    assert(reply.diff.reviewReasons.includes(reason));
    assert.equal(run('confirm',request,put(reply),fixture(file)).decision,'review_required');
  }
  rejects('revision_regression','review',put(run('offer',fixture('base'))));
});
test('reject wrong scope, unexpected fields, ambiguous JSON, expired request and changed digest',t=>{
  const put=files(t),q=run('offer',fixture('manifest'));
  for(const patch of [{project_key:'other'},{environment:'production'},{reference_sha256:'a'.repeat(64)},
    {instruction:'do not echo me'}])rejects('scope_or_reference_mismatch','review',put({...q,...patch}));
  rejects('duplicate_key','review',put('{"id":"a",'+JSON.stringify(q).slice(1)));
  rejects('invalid_or_expired_request','review',put({...q,created_ms:Date.now()-86400001}));
  rejects('manifest_digest_mismatch','review',put({...q,manifest_json:q.manifest_json+' '}));
});
test('recompute inner project and cost without resolving sender-controlled sample paths',t=>{
  const put=files(t),q=run('offer',fixture('manifest'));
  const m=JSON.parse(q.manifest_json);
  function request(){
    const manifest_json=JSON.stringify(m);
    return put({...q,manifest_json,manifest_sha256:createHash('sha256').update(manifest_json).digest('hex')});
  }
  m.project_key='other';
  rejects('different_project','review',request());
  m.project_key='vite-ai';
  m.revision='1.2.0';
  for(let i=0;i<7;i++)m.definitions.push({...m.definitions[0],id:'example_'+i,sample:'unavailable-'+i+'.sample.json'});
  assert.deepEqual(run('review',request()).blockers,['series_limit','daily_points_limit','fixed_manifest_only']);
});
test('refuse a swapped reply, changed decision, or drift in the original local manifest',t=>{
  const put=files(t),file=fixture('manifest');
  const request=put(run('offer',file)),reply=run('review',request);
  rejects('reply_mismatch','confirm',put(run('offer',file)),put(reply),file);
  rejects('reply_mismatch','confirm',request,put({...reply,activated:true}),file);
  rejects('local_manifest_changed','confirm',request,put(reply),fixture('changed'));
});
