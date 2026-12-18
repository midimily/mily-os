import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {continuous} from '../deploy/e031/continuous.mjs';

async function run(total, event) {
  const events = [];
  let clock = 0;
  const result = await continuous({
    clock:() => clock, wait:ms => { assert(ms >= 0); clock += ms; },
    tick:() => event(events.length, ms => { clock += ms; }),
    stopped:() => events.length >= total, emit:e => events.push(e)
  });
  return {events, clock, result};
}
test('continuous collector does not expire after a day or a week', async () => {
  const r = await run(15120, () => ({event:'reported'}));
  assert.equal(r.result, 'stopped');
  assert.equal(r.clock, 15119*60000);
});
test('continuous collector backs off under pressure and resumes without catch-up', async () => {
  const r = await run(6, (i,advance) => {
    if (i===4) advance(65000);
    return {event:i<3?'skipped':'reported'};
  });
  assert.deepEqual(r.events.map(e => e.nextSeconds),[60,60,300,60,120,60]);
});
test('delivery retries survive an outage, recover, and stop on permanent queue errors', async () => {
  const r=await run(200, i=>({event:i<100?'failed':i===100?'replayed':i===101?'reported':'halt'}));
  assert.deepEqual(r.events.slice(0,6).map(e=>e.nextSeconds),[60,120,240,480,900,900]);
  assert.equal(r.events[99].nextSeconds,900);
  assert.equal(r.events[100].nextSeconds,60);
  assert.equal(r.result,'halt');
  assert.equal(r.events.length,103);
});
test('rotation and pressure policy pass isolated Python SQLite tests', () => {
  const r=spawnSync('python3',['-I','-B','scripts/release/e031/test_rotation.py'],{encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);
});

import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {HostReceiver} from '../p0/collector/receiver.mjs';
import {passiveApplication} from '../deploy/e030/passive.mjs';

test('rolling E030 receiver with open Node connection preserves replay, latest evidence and scope', t => {
  const root=mkdtempSync(join(tmpdir(),'mily-e031-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const path=join(root,'receiver.sqlite');
  const scope={businessId:'vite-ai',environment:'production'};
  const id='vite-ai-production-a';
  let db=new HostReceiver(path);
  t.after(()=>db.close());
  const key=db.provision({id,...scope,ttlMs:180000});
  db.configureApplication(id,{serviceUnit:'viteai-product.service',healthProfile:'product-v1',taskKey:'approval-notice',
    ttlMs:180000,heartbeatTtlMs:180000,successTtlMs:3600000,maxBacklog:1,maxPendingAgeSeconds:60});
  const time=n=>Date.UTC(2026,0,1)+n*60000;
  const submit=(n,app,delta=0)=>db[app?'acceptApplication':'accept'](key,{schema_version:1,
    observed_at:time(n)+delta,stream_id:'a'.repeat(32),sequence:n,values:app?
      passiveApplication({unit:'viteai-product.service',state:'pass',reason:'ok',restarts:0}):
      {memory:.2,disk:.2,cpu:.1,inode:.4,uptime:n*60}},time(n));
  for(let n=1;n<=3600;n++)for(const app of [false,true])assert.equal(submit(n,app).status,'stored');
  const result=spawnSync('python3',['-I','-B','-c',`
import os,sys,sqlite3,runpy
from pathlib import Path
os.umask(0o077)
rotate=runpy.run_path("deploy/e031/rotate.py")["rotate"]
path=Path(sys.argv[1]).resolve()
db=sqlite3.connect(path)
report=rotate(db,path.parent/"backup",lambda:2**31)
assert report['archiveFiles']==2 and report['hostRows']==report['applicationRows']==2880
db.close()
`,path],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  for(const app of [false,true]){
    assert.equal(submit(3600,app).status,'duplicate');
    assert.throws(()=>submit(3600,app,1),{status:409});
    assert.throws(()=>submit(1,app),/retired sequence/);
    assert.equal(submit(3601,app).status,'stored');
  }
  db.close();
  db=new HostReceiver(path);
  assert.equal(db.read(scope,time(3601)).coverage.fresh,5);
  assert.equal(db.read({...scope,environment:'test'},time(3601)).coverage.fresh,0);
  assert.equal(db.read(scope,time(3605)).coverage.fresh,0);
  assert.equal(submit(3601,true).status,'duplicate');
  assert.throws(()=>submit(720,true),/retired sequence/);
});
