import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createProposal,validateProposal} from './tools/monitoring-kit/exchange.mjs';
import {createTestReporter} from './reporter.mjs';
const proposal=createProposal('test','-',fileURLToPath(new URL('./manifest.json',import.meta.url)));
const {manifest}=validateProposal(proposal);
const active={format:1,project_key:manifest.project_key,environment:'test',revision:manifest.revision,
  manifest_sha256:proposal.manifest_sha256,base_sha256:null,state:'active',plan_revision:'a'.repeat(64),reason:null};
const observation={id:manifest.definitions[0].id,sample:proposal.samples[0]};
const stream='b'.repeat(32);

test('scope, current plan and binding are required',()=>{
  assert.throws(()=>createTestReporter({...proposal,environment:'production'},active),/unexpected_scope/);
  assert.throws(()=>createTestReporter(proposal,{...active,project_key:'different.'}),/receipt_mismatch/);
  assert.throws(()=>createTestReporter(proposal,{...active,state:'pending',plan_revision:null}),/inactive_plan/);
  const prepare=createTestReporter(proposal,active);
  assert.throws(()=>prepare(stream,1,[observation,observation]),/duplicate_series/);
  assert.throws(()=>prepare(stream,1,[{id:'!',sample:{}}]),/undeclared_definition/);
  assert.throws(()=>prepare(stream,1,[{...observation,sample:{...observation.sample,raw:'forbidden'}}]));
});

test('retries reuse immutable bytes and require a matching ACK',()=>{
  const prepare=createTestReporter(proposal,active);
  const packet=prepare(stream,1,[observation]);
  assert.equal(packet.body,prepare(stream,1,[observation]).body);
  const ack={plan_revision:active.plan_revision,stream_id:stream,sequence:1,status:'stored'};
  assert.equal(packet.match(ack),'stored');
  assert.equal(packet.match({...ack,status:'duplicate'}),'duplicate');
  for(const patch of [{sequence:2},{status:'rejected'},{plan_revision:'c'.repeat(64)}])
    assert.throws(()=>packet.match({...ack,...patch}),/receipt_mismatch/);
});
