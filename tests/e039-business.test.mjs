import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {businessReading,resourceView} from '../p0/alpha/resource-panel.js';

test('E039-E approval evidence is scoped, bounded and attributable to one stream without SSH',()=>{
  const r=spawnSync('python3',['-I','-B','scripts/release/e039/test_approval.py'],{encoding:'utf8',timeout:15000});
  assert.equal(r.status,0,r.stderr);
  assert.match(r.stderr,/Ran [1-9]\d* tests/);
  assert.match(r.stderr,/\nOK\s*$/);
});

test('task preview distinguishes an empty queue from missing evidence and unknown success',()=>{
  const c={template:'task.v1',quality:'partial',value:{backlog:0,oldestPendingAgeSeconds:0,lastSuccessAt:null,lastHeartbeatAt:null}};
  assert.deepEqual(businessReading(c),['积压 0 条','最久等待 0 秒','心跳 未知','最近成功 未知']);
  c.value.backlog=c.value.oldestPendingAgeSeconds=null;
  assert.deepEqual(businessReading(c).slice(0,2),['积压未知','最久等待 未知']);
  for(const quality of ['missing','expired','clock_skew'])assert.equal(businessReading({...c,quality})[0],'未知');
});

test('test ratio preview leaves zero samples, invalid proportions, wrong scopes and expired values unavailable',()=>{
  const business={id:'vite-ai',environment:'test'};
  const value={ratio:.85,total:20,failed:2,unknown:1,windowStart:100000,windowEnd:1000000};
  const row={resourceKey:'approval-notice',name:'审批通知实际投递率',definitionId:'notice_send',
    definitionVersion:'1.0.0',template:'ratio.v1',quality:'partial',value,expiresAt:1050000};
  const data={scope:{businessId:business.id,environment:business.environment},planRevision:'a'.repeat(64),
    coverage:{expected:1},health:'unknown',checks:[row],evaluatedAt:1000000,authorizationExpiresAt:1090000};
  const read=elapsed=>businessReading(resourceView(data,business,elapsed).checks[0]);
  assert.deepEqual(read(49999).slice(0,2),['85.00%','20 个样本 · 失败 2 · 未知 1']);
  assert.equal(read(50000)[0],'未知');
  assert.throws(()=>read(90000),/activation_expired/);
  assert.throws(()=>resourceView(data,{...business,environment:'production'},0),/invalid_projection/);
  for(const bad of [{total:0},{ratio:1.01},{ratio:null},{unknown:19}]){
    assert.throws(()=>businessReading({...row,value:{...value,...bad}}),/invalid_ratio/);
  }
  row.quality='no_samples';
  assert.deepEqual(read(0),['未知','本窗口没有样本']);
});

test('E039-F approval continuity, cross-host timing and performance guardrails without live traffic',()=>{
  const r=spawnSync('python3',['-I','-B','scripts/release/e039/test_continuous.py'],{encoding:'utf8',timeout:15000});
  assert.equal(r.status,0,r.stderr);
  assert.match(r.stderr,/Ran [1-9]\d* tests/);
  assert.match(r.stderr,/\nOK\s*$/);
});
