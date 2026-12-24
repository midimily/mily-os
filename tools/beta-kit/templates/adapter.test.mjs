import test from 'node:test';
import assert from 'node:assert/strict';
import {observation} from './adapter.mjs';
import manifest from './manifest.json' with {type:'json'};

test('synthetic task and completed windows preserve unknowns and reject raw data',()=>{
  const [job,ratio]=manifest.definitions,at=1797469200000;
  const task={at,heartbeat:at,success:null,backlog:null,oldestSeconds:null};
  assert.equal(observation(job,task).sample.last_success_at,null);
  assert.throws(()=>observation(job,{...task,success:at+6000}),/invalid_task_clock/);
  assert.throws(()=>observation(job,{...task,raw:'untrusted'}),/invalid_source/);
  const window={at,start:at-900000,end:at,counts:{sent:17,failed:2,unknown:1},dimensions:{}};
  assert.equal(observation(ratio,window).sample.counts.unknown,1);
  assert.throws(()=>observation(ratio,{...window,end:at+1}),/invalid_ratio_window/);
  assert.throws(()=>observation(ratio,{...window,counts:{sent:1,failed:-1,unknown:0}}),/invalid_ratio_counts/);
});
