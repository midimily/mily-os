// Destructive cases are confined to a new, disposable receiver with synthetic minute timestamps.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {HostReceiver} from '../../../p0/collector/receiver.mjs';
import {productRepository} from '../../../p0/alpha/overview.mjs';
import {IdentityStore} from '../../../p0/identity/store.mjs';
import {readBusinessMonitoring} from '../../../p0/identity/monitoring.mjs';

process.umask(0o077);
const dir=mkdtempSync(join(tmpdir(),'mily-e031-lab-'));
const path=join(dir,'receiver.sqlite');
const scope={businessId:'capacity-lab',environment:'test'};
const other={...scope,environment:'secondary'};
const now=seq=>Date.UTC(2026,0,1)+seq*60000;
const make=(seq,app)=>({
  schema_version:1,stream_id:(app?'a':'b').repeat(32),sequence:seq,observed_at:now(seq),
  values:app?{healthProfile:'product-v1',service:{unit:'fixture.service',state:'pass',reason:'ok',restarts:0},
    live:{state:'unknown',reason:'not_configured'},ready:{state:'unknown',reason:'not_configured'},
    task:null,taskError:'not_configured'}:{cpu:0.13,memory:0.23,disk:0.34,inode:0.4,uptime:seq*60}
});
let db,store;
try {
  store=new IdentityStore(join(dir,'identity.sqlite'));
  store.enroll({subjects:['viewer'],businesses:[scope,other].map(s=>({id:s.businessId,environment:s.environment,name:'Lab'})),
    grants:[{subject:'viewer',...scope}]});
  const token=store.redeem(store.issue('viewer','viewer:'+Buffer.alloc(32,9).toString('base64'))).token;
  db=new HostReceiver(path);
  const key=db.provision({id:'lab-primary',...scope,ttlMs:180000});
  const secondary=db.provision({id:'lab-control',...other,ttlMs:180000});
  db.configureApplication('lab-primary',{serviceUnit:'fixture.service',healthProfile:'product-v1',
    taskKey:'fixture',ttlMs:180000,heartbeatTtlMs:180000,successTtlMs:3600000,maxBacklog:1,maxPendingAgeSeconds:60});
  const read=(at,requested=scope)=>readBusinessMonitoring(store,productRepository(db),token,requested,()=>at);
  const submit=(n,app)=>db[app?'acceptApplication':'accept'](key,make(n,app),now(n));
  const checkpoints=[];
  for(let n=1;n<=5000;n++){
    assert.equal(submit(n,false).status,'stored');
    if(n===5000)assert.throws(()=>submit(n+1,false),{status:503,code:'receiver_capacity'});
    assert.equal(submit(n,true).status,'stored');
    if([1,1440,4872,5000].includes(n)){
      const durations=[];
      for(let probe=0;probe<20;probe++){
        const start=performance.now();
        const view=await read(now(n));
        durations.push(performance.now()-start);
        assert.equal(view.coverage.fresh,6);
        assert.equal(view.health,'unknown');
        assert.equal(view.checks.find(c=>c.checkId==='uptime').value,n*60);
      }
      durations.sort((a,b)=>a-b);
      checkpoints.push({perStream:n,bytes:statSync(path).size,localReadP95Ms:+durations[18].toFixed(2)});
    }
  }
  db.close();db=undefined;db=new HostReceiver(path);
  for(const app of [false,true]){
    assert.throws(()=>submit(5001,app),{status:503,code:'receiver_capacity'});
    for (const n of [1,5000]) assert.equal(submit(n,app).status,'duplicate');
    const conflicting=make(1,app);
    conflicting.observed_at++;
    assert.throws(()=>db[app?'acceptApplication':'accept'](key,conflicting,now(5001)),{status:409,code:'sample_conflict'});
  }
  assert.equal(db.accept(secondary,make(5001,false),now(5001)).status,'stored');
  await assert.rejects(read(now(5001),other),{status:404});
  const expired=await read(now(5003));
  assert.equal(expired.coverage.fresh,0);
  assert.equal(expired.health,'unknown');
  console.log(JSON.stringify({node:process.version,platform:process.platform,arch:process.arch,
    samples:10000,checkpoints,at5001:'receiver_capacity',duplicateAfterReopen:true,
    independentInstallation:true,expired:'unknown',capacityValidated:false}));
} finally {
  db?.close();
  store?.close();
  rmSync(dir,{recursive:true,force:true});
}
