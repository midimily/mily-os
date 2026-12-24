import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {hostPacket,createProposal} from './vendor/tools/beta-kit/sdk.mjs';
import {inspect} from './vendor/tools/beta-kit/project.mjs';
import {simulate} from './vendor/tools/beta-kit/simulate.mjs';
import {readJson} from './vendor/tools/monitoring-kit/input.mjs';

const dir=fileURLToPath(new URL('.',import.meta.url));
const {scope}=inspect(dir);
const proposal=scope.mode==='host'?null:createProposal(scope.environment,'-',dir+'manifest.json');
const fixture=scope.mode==='business'?null:readJson(dir+'host.sample.json').value;
const stream='f'.repeat(32),now=proposal?.samples[0].observed_at??fixture.observed_at;
test('receipt loss, retry, time boundaries and revocation',()=>{
  const receiver=simulate({...scope,proposal,expiresAt:now+600000000});
  try{
    const kind=proposal?'business':'host';
    const build=n=>proposal?receiver.prepare(stream,n,[{id:JSON.parse(proposal.manifest_json).definitions[0].id,
      sample:proposal.samples[0]}],now):hostPacket(stream,n,fixture);
    const first=build(1),receipt=receiver.accept(kind,first.body,now);
    assert.equal(first.match(receipt),'stored');
    assert.throws(()=>first.match({...receipt,sequence:2}),/receipt_mismatch/);
    assert.equal(first.match(receiver.accept(kind,first.body,now)),'duplicate');
    if(proposal){
      assert.throws(()=>first.match({...receipt,plan_revision:'0'.repeat(64)}),/receipt_mismatch/);
      receiver.accept(kind,build(3).body,now);
      assert.throws(()=>receiver.accept(kind,build(2).body,now),/sequence_too_old/);
      assert.equal(receiver.read(now).points,2);
      const limited=simulate({...scope,proposal,expiresAt:now+60000,limit:1});
      try{
        limited.accept(kind,first.body,now);
        assert.throws(()=>limited.accept(kind,build(2).body,now),/write_limit/);
        assert.equal(limited.read(now).points,1);
      }finally{limited.close();}
      assert.ok(receiver.read(now+300000000).coverage.expired>0);
    }else{
      assert.throws(()=>receiver.accept(kind,hostPacket(stream,1,{...fixture,observed_at:now+1}).body,now),/sample_conflict/);
      assert.equal(receiver.read(now+180000).host.quality,'expired');
      const missing=hostPacket(stream,2,{...fixture,values:{...fixture.values,cpu:null}});
      receiver.accept(kind,missing.body,now);
      assert.equal(receiver.read(now).host.quality,'partial');
    }
    assert.throws(()=>receiver.accept(kind,first.body,now+600000000),/plan_expired/);
    receiver.revoke();
    assert.throws(()=>receiver.accept(kind,first.body,now),/grant_revoked/);
    assert.throws(()=>receiver.read(now),/grant_revoked/);
  }finally{receiver.close();}
});
