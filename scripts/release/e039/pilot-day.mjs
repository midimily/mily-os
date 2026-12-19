import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {PlatformRegistry} from '../../../p0/platform/registry.mjs';
import {openActivation} from '../../../p0/platform/activation.mjs';
import {stagePilot} from '../../../deploy/e039/provision.mjs';
import {matchReceipt} from '../../../tools/monitoring-kit/exchange.mjs';
import {matchBatchReceipt} from '../../../tools/monitoring-kit/batch.mjs';
import {issuer} from './fixture.mjs';
import {proposal,checkTrace} from './evidence.mjs';

// Independent simulation at B. The offline packets are rejected as-is.
// Generate a new stream in the lab from the verified synthetic events only.
export async function pilotDay(dir,trace,example,start){
  const attempts=checkTrace(trace,example,start);
  const owner=issuer(),lifetime=3*86400000;
  const first=owner.issue({lifetime});
  const stream=randomBytes(16).toString('hex');
  const initial=join(dir,'initial'),rotated=join(dir,'rotated');
  let now=start,registry,approval,reader,token,plan,stored=0,duplicates=0;
  function open(home,credentials){
    const active=openActivation(home,owner.pem,()=>now,'production');
    registry=new PlatformRegistry(active.database,{clock:()=>now});
    approval=active.approval;
    reader=active.bindings[0].reader;
    token=credentials.collector;
    const current=registry.collectorPlan(token,active.scope,approval);
    assert.equal(matchReceipt(proposal,current).state,'active');
    assert.equal(current.plan_revision,first.revision);
    plan=current.plan_revision;
  }
  const accept=batch=>registry.accept(token,batch,now,approval);
  const view=()=>registry.dashboard(reader,now,approval);
  const status=()=>registry.diagnostics(reader,now,approval);
  try{
    await stagePilot({action:'enroll',destination:initial,pem:owner.pem,grant:first.grant});
    open(initial,first);
    for(const packet of [example,attempts[0]])assert.throws(()=>accept(packet),/plan_mismatch/);
    assert.equal(status().utcPoints.used,0);
    for(const [i,attempt] of attempts.entries()){
      now=start+Math.max(0,i-1)*300000;
      if(i===1){
        registry.close();
        registry=null;
        const next=owner.issue({lifetime,revision:plan,now:Date.now()-1000});
        await stagePilot({action:'rotate',source:initial,destination:rotated,pem:owner.pem,grant:next.grant});
        open(rotated,next);
        assert.throws(()=>registry.accept(first.collector,attempt,now,approval),/unauthorized/);
        assert.throws(()=>registry.dashboard(first.grant.reader,now,approval),/unauthorized/);
      }
      const batch={schema_version:2,plan_revision:plan,stream_id:stream,sequence:attempt.sequence,events:attempt.events};
      const ack=accept(batch);
      matchBatchReceipt(batch,ack);
      assert.equal(ack.status,i===0?'stored':trace.receipts[i-1].status);
      if(ack.status==='stored')stored++;
      else duplicates++;
      if(i===1){
        const conflict=structuredClone(batch);
        conflict.events[0].sample.backlog++;
        assert.throws(()=>accept(conflict),/batch_conflict/);
        assert.equal(status().utcPoints.used,1);
      }
    }
    const {utcPoints}=status();
    assert.deepEqual(utcPoints,{used:288,limit:320,remaining:32});
    assert.equal(stored,288);
    assert.equal(duplicates,1);
    const result=view(),check=result.checks[0];
    assert.equal(result.health,'unknown');
    assert.equal(check.quality,'partial');
    assert.deepEqual(check.value,{lastHeartbeatAt:now-25000,lastSuccessAt:null,backlog:3,oldestPendingAgeSeconds:94});
    now+=875000;
    const queue=view().checks[0].value;
    assert.equal(queue.lastHeartbeatAt,null);
    assert.equal(queue.backlog,3);
    now+=25000;
    assert.equal(status().series[0].state,'expired');
    return {stored,duplicates,utcPoints,oldKeysRejected:true,conflictRejected:true,offlinePlansRejected:true,
      quality:check.quality,heartbeatExpiredBeforeQueue:true,queueExpiredAtSeconds:900};
  }finally{registry?.close();}
}
