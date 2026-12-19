import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prioritize} from '../p0/platform/diagnosis.mjs';
const platform={pulse:{status:'ready'}};
const stream=(...checks)=>({kind:'application',state:'enabled',checks});
const off=checkId=>({checkId,sourceReason:'not_configured',reason:'invalid',value:null});
test('E041-C ranks hard failures first, accounts for missing or stale evidence and groups only related checks',()=>{
  const input=stream(off('ready'),off('task-success'),off('task-backlog'),
    {checkId:'service',reason:'fresh',status:'fail',value:'private'},
    {checkId:'live',reason:'expired',status:'unknown',sourceReason:'not_configured'});
  const result=prioritize([input],platform,null);
  assert.deepEqual(result,{mode:'local',findings:[
    {priority:1,code:'service_failure',refs:['service']},
    {priority:2,code:'expired',refs:['live']},
    {priority:3,code:'probe_off',refs:['ready']},
    {priority:3,code:'task_off',refs:['task-success','task-backlog']}]});
});
test('E041-C limited reader has no hidden series, plan totals or implied all-clear',()=>{
  const extension={series:[{state:'fresh'},{state:'no_samples',name:'private'},{state:'awaiting_first'}]};
  const limited=prioritize([],platform,extension);
  assert.deepEqual(limited.findings,[{priority:2,code:'extension',refs:[1]}]);
  assert.deepEqual(prioritize([],platform,null),{mode:'local',findings:[]});
  const unavailable=prioritize([{kind:'host',state:'revoked'}],{pulse:{status:'unknown'}},
    {...extension,utcPoints:{remaining:0}});
  assert.deepEqual(unavailable.findings.map(f=>f.code),['pulse','source','quota','extension']);
});
