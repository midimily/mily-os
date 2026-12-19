// Accelerated UTC day. Use the signed sender's queue and the platform's real
// SQLite acceptance, receipt and history code. No network, MySQL or VPS.
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {PlatformRegistry} from '../../../p0/platform/registry.mjs';
import {openActivation} from '../../../p0/platform/activation.mjs';
import {TrendStore} from '../../../p0/platform/trends.mjs';
import {pair} from './fixture.mjs';
import {manifest,prepareSender,relay,debSha} from './v17.mjs';

process.umask(0o077);
const dir=mkdtempSync(join(realpathSync(tmpdir()),'e039-day-'));
const home=join(dir,'resources'),db=join(home,'platform.sqlite'),path=join(dir,'trends.sqlite');
const day=86400000,start=(Math.floor(Date.now()/day)+1)*day+35000;
let registry,history,now=start;
try {
  const cwd=prepareSender(dir,true);
  const {testKey,testToken}=await pair(dir,manifest);
  const {scope,approval,bindings,current}=openActivation(home,testKey,()=>now);
  const reader=bindings[0].reader;
  function open(){
    registry=new PlatformRegistry(db,{clock:()=>now});
    history=new TrendStore(path);
  }
  open();
  const plan=()=>registry.collectorPlan(testToken,scope,approval);
  const active=plan();
  assert.equal(active.revision,'1.2.0');
  const counts={approval_delivery:0,notice_send:0,wechat_execution:0,moment_execution:0};
  let stored=0,duplicates=0,lostPacket,first,last,queue,expired=false;
  await relay(cwd,{start,active},({body,now:stamp,peakQueued,finalQueued})=>{
    if(peakQueued!==undefined){
      assert.equal(finalQueued,0);
      queue={peakQueued,finalQueued};
      return;
    }
    assert(stamp>=now&&stamp<start+day);
    now=stamp;
    assert(current());
    if(body===null){
      if(lostPacket){
        const result=registry.dashboard(reader,now,approval);
        assert.equal(result.checks.find(x=>x.definitionId==='approval_delivery').quality,'expired');
        expired=true;
      }
      return plan();
    }
    const batch=JSON.parse(body);
    const ack=registry.accept(testToken,batch,now,approval,(...args)=>history.v2(scope,...args));
    if(lostPacket){
      assert.equal(body,lostPacket);
      assert.equal(ack.status,'duplicate');
      duplicates++;
      lostPacket=null;
      return ack;
    }
    assert.equal(ack.status,'stored');
    assert.equal(ack.sequence,++stored);
    first??=batch;
    last=batch;
    for(const event of batch.events)counts[event.definition_id]++;
    history.flush(now);
    if(stored===601){
      // Discard one successful ACK and reopen the receiver while A is unavailable.
      lostPacket=body;
      history.close();
      registry.close();
      open();
      return null;
    }
    return ack;
  },true);
  assert(queue&&expired&&duplicates===1&&stored===1440);
  assert.deepEqual(counts,{approval_delivery:1440,notice_send:96,wechat_execution:288,moment_execution:144});
  assert.equal(registry.accept(testToken,last,now,approval).status,'duplicate');
  assert.throws(()=>registry.accept(testToken,first,now,approval),/sequence_too_old/);
  const report=registry.diagnostics(reader,now,approval);
  assert.deepEqual(report.utcPoints,{used:1968,limit:2000,remaining:32});
  const view=history.read(scope,null,{installationId:scope.installationId,...report},'24h',now);
  assert.equal(view.groups.length,4);
  for(const group of view.groups){
    const item=group.series.find(s=>s.id==='backlog'||s.id==='ratio');
    const expected=item.id==='ratio'?96:group.label.includes('wechat-execution')?288:
      group.label.includes('moment-execution')?144:1440;
    assert.equal(item.points.reduce((sum,p)=>sum+(p?.count??0),0),expected,group.label);
  }
  const check=new DatabaseSync(db,{readOnly:true});
  try {
    assert.equal(check.prepare('SELECT count(*) n FROM e033_receipts').get().n,64);
    assert.equal(check.prepare('SELECT count(*) n FROM e033_latest').get().n,4);
  } finally {check.close();}
  console.log(JSON.stringify({exercise:'E039-B',accelerated:true,debSha,counts,stored,duplicates,...queue,
    observedExpiredDuringGap:expired,utcPoints:report.utcPoints,retainedReceipts:64,trendCountsMatched:true,
    bytes:{registry:statSync(db).size,history:statSync(path).size,sender:statSync(join(cwd,'queue/queue.db')).size},
    capacityValidated:false,productionReady:false}));
} finally {
  history?.close();
  registry?.close();
  rmSync(dir,{recursive:true,force:true});
}
