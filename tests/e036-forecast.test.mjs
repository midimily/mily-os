import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,copyFileSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {manifest,policy,pin} from '../deploy/e034/policy.mjs';
const dir='docs/integration/examples/';
const fixed=dir+'vite-ai.manifest.json';
const json=path=>JSON.parse(readFileSync(path));
function run(...args) {
  const {status,stdout,stderr}=spawnSync(process.execPath,['tools/monitoring-kit/forecast.mjs',...args],{encoding:'utf8'});
  if(status!==0){
    assert.equal(stdout,'');
    throw Error(JSON.parse(stderr).error);
  }
  return JSON.parse(stdout);
}
function fixture(t) {
  const folder=mkdtempSync(join(tmpdir(),'mily-forecast-'));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  let id=0;
  const put=(value,name='case-'+(++id)+'.json')=>{
    const file=join(folder,name);
    writeFileSync(file,JSON.stringify(value));
    return file;
  };
  function candidate(interval) {
    const data=json(fixed);
    for(const d of data.definitions)copyFileSync(dir+d.sample,join(folder,d.sample));
    data.revision='1.2.0';
    data.resources.push({...data.resources[0],key:'queue'});
    const first=data.definitions[0],sample='queue.sample.json';
    data.definitions.push({...first,id:'new_task',interval_seconds:interval,source_alias:'queue_status',resource:'queue',sample});
    put({...json(dir+first.sample),task_key:'queue'},sample);
    return put(data);
  }
  return {put,candidate};
}
test('E036 matches deployment policy and distinguishes unauthorised additions from quota excess',t=>{
  const base=run('local',fixed);
  assert.equal(base.manifest_sha256,manifest);
  assert.equal(base.maxSeries,policy.maxSeries);
  assert.equal(base.maxDailyPoints,policy.maxDailyPoints);
  assert.equal(base.remainingPoints,464);
  assert.deepEqual(base.definitions.map(d=>d.minimum_seconds),policy.sources.map(s=>s.minimumSeconds));
  assert.deepEqual(base.definitions.map(d=>d.evidence_ttl_seconds),[180,2700]);
  const {candidate}=fixture(t);
  const minute=run('local',candidate(60)),five=run('local',candidate(300));
  assert.deepEqual(minute.blockers,['daily_points_limit','fixed_manifest_only']);
  assert.equal(minute.remainingPoints,-976);
  assert.equal(five.remainingPoints,176);
  assert.equal(five.definitions.at(-1).binding,'approval_required');
  assert.deepEqual(five.blockers,['fixed_manifest_only']);
  assert.equal(run('local',dir+'vite-ai.retired.json').retired[0].id,'notice_send');
});
test('E037 offline draft binds both baselines, candidate and fixtures, refuses stale or forged replies',t=>{
  const {candidate,put}=fixture(t);
  const target=candidate(300),draft=run('draft',target),request=put(draft);
  assert.equal(draft.base_plan_revision,pin);
  assert.equal(draft.installation_id,policy.installationId);
  const report=run('inspect',request),reply=put(report);
  assert.equal(run('confirm',request,reply,target).correlation,'matched');
  assert.equal(report.activated,false);
  assert.equal(report.grant,'unknown');
  assert.doesNotMatch(JSON.stringify(report),/last_success_at|manifest_json/);
  for(const patch of [{environment:'production'},{installation_id:'wrong'},{base_plan_revision:'0'.repeat(64)},
    {extra:'unauthorized'},{created_ms:Date.now()-86400000},{proposal:{...draft.proposal,environment:'production'}},
    {proposal:{...draft.proposal,base_sha256:null}},{proposal:{...draft.proposal,manifest_json:'{}'}}]) {
    assert.throws(()=>run('inspect',put({...draft,...patch})),/mismatch|expired/);
  }
  assert.throws(()=>run('confirm',request,put({...report,activated:true}),target),/reply_mismatch/);
  assert.throws(()=>run('confirm',request,reply,candidate(60)),/local_candidate_changed/);
  assert.throws(()=>run('draft',fixed),/no_change/);
});
