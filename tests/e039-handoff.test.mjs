import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {digest} from '../p0/platform/activation.mjs';
import {issuer,sample} from '../scripts/release/e039/fixture.mjs';
import {checkFiles,expectedReport,checkTrace,offlinePlan} from '../scripts/release/e039/evidence.mjs';
import {pilotDay} from '../scripts/release/e039/pilot-day.mjs';

const start=(Math.floor(Date.now()/86400000)+1)*86400000+35000;
function synthetic(time=start,sequence=1,plan='0'.repeat(64)){
  const batch=sample(plan,time,sequence);
  batch.stream_id='c'.repeat(32);
  Object.assign(batch.events[0].sample,{last_heartbeat_at:time-25000,backlog:3,oldest_pending_age_seconds:94});
  return batch;
}
const bytes=value=>Buffer.from(JSON.stringify(value));
function replay(){
  const attempts=[],receipts=[];
  for(let i=1;i<=288;i++){
    const packet=synthetic(start+(i-1)*300000,i,offlinePlan);
    const {plan_revision,stream_id,sequence}=packet;
    if(i===1)attempts.push([1,JSON.stringify(packet)]);
    attempts.push([2,JSON.stringify(packet)]);
    receipts.push({status:i===1?'duplicate':'stored',plan_revision,stream_id,sequence});
  }
  return {attempts,receipts};
}

test('E039-C rejects offline plans even when supplied by the signing owner',()=>{
  for(const revision of ['0'.repeat(64),offlinePlan]){
    assert.throws(()=>issuer().issue({revision}),/invalid_production_binding/);
  }
});

test('E039-C refuses forged activation, extra fields, changed scope, digest, success and ambiguous JSON',()=>{
  const batch=synthetic(),raw=bytes(batch);
  const report=expectedReport(digest(raw));
  assert.deepEqual(checkFiles(bytes(report),raw).batch,batch);
  for(const change of [{reported:true},{activated:true},{productionReady:true},{grant:'active'},
    {environment:'test'},{batchSha256:digest('other')},{kitSha256:digest('other')},
    {simulatedDay:{...report.simulatedDay,unique:287}}]){
    assert.throws(()=>checkFiles(bytes({...report,...change}),raw));
  }
  assert.throws(()=>checkFiles(Buffer.from('{"reported":false,'+JSON.stringify(report).slice(1)),raw),/duplicate_key/);
  batch.events[0].sample.last_success_at=start;
  assert.throws(()=>checkFiles(bytes(expectedReport(digest(bytes(batch)))),bytes(batch)),/unapproved_success/);
});

test('E039-C archive reader verifies all entries and refuses unexpected paths, duplicate names or invalid sums',()=>{
  function archive(mode){
    const result=spawnSync('python3',['-I','-B','-c',`
import hashlib, sys, zipfile, io
buf=io.BytesIO()
names=["report.json","batch.json","E039.md"]
with zipfile.ZipFile(buf,"w") as z:
    for name in names: z.writestr(name,b"{}")
    sums="".join(hashlib.sha256(b"{}").hexdigest()+"  "+name+"\\n" for name in names)
    z.writestr("SHA256SUMS",sums if sys.argv[1]!="bad" else sums[1:])
    if sys.argv[1] not in ("ok","bad"): z.writestr(sys.argv[1],b"{}")
sys.stdout.buffer.write(buf.getvalue())
`,mode]);
    assert.equal(result.status,0);
    return spawnSync('python3',['-I','-B','scripts/release/e039/offline-peer.py','read'],{input:result.stdout});
  }
  assert.equal(archive('ok').status,0);
  for(const invalid of ['bad','../report.json','batch.json','extra']){
    const result=archive(invalid);
    assert.equal(result.status,1);
    assert.match(String(result.stderr),/invalid_offline_evidence/);
    assert.equal(result.stdout.length,0);
  }
});

test('E039-C rejects a changed retry and receipt, unexpected timing and missing attempts',()=>{
  for(const mutate of [
    t=>{t.attempts[1][1]+=' ';},
    t=>{t.receipts[0].status='stored';},
    t=>{t.receipts[3].sequence++;},
    t=>{t.attempts[1][0]=1;},
    t=>{t.attempts[4][1]=JSON.stringify(synthetic(start,4,offlinePlan));},
    t=>{t.attempts.pop();}
  ]){
    const trace=replay();
    mutate(trace);
    assert.throws(()=>checkTrace(trace,synthetic(),start));
  }
});

test('E039-C whole UTC day in an isolated database includes rotation, lost receipt, quota and separate expiries',async t=>{
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'e039-day-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const outcome=await pilotDay(dir,replay(),synthetic(),start);
  assert.deepEqual(outcome.utcPoints,{used:288,limit:320,remaining:32});
  assert.equal(outcome.duplicates,1);
  assert.equal(outcome.quality,'partial');
  assert.equal(outcome.queueExpiredAtSeconds,900);
  assert(!JSON.stringify(outcome).includes(offlinePlan));
});
