// Accelerated storage exercise with synthetic, pre-validated observations.
// No network, production identities, public endpoints or real-time capacity claim.
import {mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {TrendStore} from '../../../p0/platform/trends.mjs';
import {operatingSample,arrivalTracker} from '../../../p0/platform/history-runtime.mjs';
const minute=60000,steps=8*1440;
const dir=mkdtempSync(join(tmpdir(),'e038-replay-')),path=join(dir,'trends.sqlite');
const read=name=>JSON.parse(readFileSync(new URL('../../../docs/integration/wire/'+name+'.json',import.meta.url)));
const begin=Date.UTC(2026,11,1),scope={businessId:'vite-ai',environment:'production'};
const source={business:scope.businessId,environment:scope.environment,id:'vite-ai-production-a'};
const test={...scope,environment:'test',installationId:'vite-ai-test-e034'},plan='a'.repeat(64);
const host=read('host'),app=read('application'),[task,ratio]=read('batch').events;
const extra=['wechat','moment'].map(name=>({...task,definition_id:name+'_execution',resource_key:name+'-execution'}));
const access={...test,planRevision:plan,series:[task,ratio,...extra].map(e=>({name:e.definition_id,definitionId:e.definition_id,
  resourceKey:e.resource_key,dimensions:{},template:e===ratio?'ratio.v1':'task.v1'}))};
const stats={...operatingSample({activeId:()=>null},'a'.repeat(36),'e038-'+'0'.repeat(24)),
  memory:200*1048576,available:300*1048576,receiver:10485760,history:1048576,resources:40960,archiveFiles:3,swap:0};
const start=performance.now(),cost=[],arrivals=arrivalTracker();
for(const app of [false,true]) {
  arrivals.stored(source,app,begin-240000);
  arrivals.stored(source,app,begin-60000);
}
try {
  const history=new TrendStore(path,()=>2048*1048576);
  try {
    for(let i=0;i<steps;i++){
      const now=begin+i*minute;
      host.observed_at=app.observed_at=app.values.task.observed_at=now;
      app.values.task.last_success_at=now-15000;
      app.values.task.last_heartbeat_at=now-1000;
      host.values.cpu=(i%100)/100;
      const items=[task];
      if(!(i%5))items.push(extra[0]);
      if(!(i%10))items.push(extra[1]);
      if(!(i%15)) {
        Object.assign(ratio.sample,{observed_at:now,window_end:now,window_start:now-15*minute});
        items.push(ratio);
      }
      task.sample.observed_at=task.sample.last_heartbeat_at=now;
      const t=performance.now();
      history.v1(source,false,host,now);
      history.v1(source,true,app,now);
      history.v2(test,plan,items,now);
      arrivals.stored(source,false,now);
      arrivals.stored(source,true,now);
      history.flush(now,{...stats,...arrivals.snapshot()});
      cost.push(performance.now()-t);
    }
    const now=begin+(steps-1)*minute;
    const readMs={};
    for(const [window,n] of [['1h',60],['24h',1440],['7d',10080]]) {
      const tick=performance.now();
      const view=history.read(scope,source.id,null,window,now);
      const v2=history.read(test,null,access,window,now);
      readMs[window]=+(performance.now()-tick).toFixed(2);
      for(const group of view.groups)for(const row of group.series)
        assert.equal(row.points.reduce((sum,p)=>sum+(p?.count??0),0),row.id==='ready'?0:n);
      assert.equal(v2.groups[1].series[0].points.reduce((sum,p)=>sum+(p?.count??0),0),n/15);
      assert.equal(v2.groups[3].series[2].points.reduce((sum,p)=>sum+(p?.count??0),0),n/10);
    }
    const db=new DatabaseSync(path,{readOnly:true});
    try {
      const {expired,evicted,lost}=db.prepare('SELECT * FROM counters').get();
      const samples=db.prepare('SELECT COUNT(*) n FROM operating').get().n;
      const size=statSync(path).size;
      assert.equal(samples,10080);
      assert(expired>0&&evicted===0&&lost===0&&size<=24*1048576);
      console.log(JSON.stringify({synthetic:true,steps,samples,size,expired,evicted,lost,
        flushP95Ms:+cost.sort((a,b)=>a-b)[Math.floor(steps*.95)].toFixed(3),readMs,
        elapsedMs:Math.round(performance.now()-start),capacityValidated:false}));
    } finally {db.close();}
  } finally {history.close();}
} finally {rmSync(dir,{recursive:true,force:true});}
