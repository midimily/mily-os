// Fault drill restricted to a disposable local child, synthetic role and private directory.
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {PlatformRegistry} from '../p0/platform/registry.mjs';
import {openLab} from '../p0/platform/http.mjs';
import {Observer,probeLocal,INTERVAL} from '../p0/platform/observer.mjs';

process.umask(0o077);
if (process.send && process.argv[2]==='child') {
  const db=new PlatformRegistry('isolated.sqlite');
  const lab=await openLab(db);
  process.on('disconnect',async()=>{await lab.close();db.close();});
  process.send({port:Number(new URL(lab.origin).port)});
} else {
  assert.equal(process.argv.length,2);
  const dir=mkdtempSync(join(tmpdir(),'mily-drill-'));
  const server=new PlatformRegistry(join(dir,'isolated.sqlite'));
  const {reader}=server.enroll({businessId:'lab',installationId:'observer',environment:'test',ttlMs:180000,
    maxSeries:1,maxDailyPoints:1440,sources:[{resource:'sample',alias:'summary',template:'task.v1',minimumSeconds:60}]});
  server.close();
  let child,port;
  const deliveries=[];
  const state=join(dir,'observer.sqlite');
  const start=performance.now();
  async function boot() {
    child=fork(new URL(import.meta.url),['child'],{cwd:dir,stdio:['ignore','ignore','inherit','ipc']});
    const [result]=await once(child,'message',{signal:AbortSignal.timeout(8000)});
    port=result.port;
  }
  async function check(tick,expected,action) {
    if(tick) await wait(Math.max(1,tick*INTERVAL-(performance.now()-start)));
    const reason=await probeLocal(port,reader);
    const observer=new Observer(state,'loopback',{notifications:true});
    try {
      const report=observer.record(reason);
      const delivery=await observer.flush(async(channel,event)=>{
        deliveries.push([channel,event.action]);
        return channel==='backup';
      });
      console.log(JSON.stringify({delivery,elapsedMs:Math.round(performance.now()-start),state:report.reachability,
        reason,transition:report.event?.action??null,eventRows:observer.history().length}));
      assert.equal(report.reachability,expected);
      assert.equal(report.event?.action,action);
      if (action==='recovered') {
        assert.deepEqual(deliveries,[['primary','opened'],['backup','opened'],['backup','recovered']]);
        assert.equal(delivery.state,'accepted');
        const events=observer.history();
        assert.equal(events.length,2);
        assert.equal(events[0].incident,events[1].incident);
      }
    } finally {observer.close();}
  }
  async function terminate() {
    if(!child || child.exitCode!==null || child.signalCode!==null) return;
    const exit=once(child,'exit');
    child.kill('SIGKILL');
    await exit;
  }
  try {
    await boot();
    await check(0,'reachable');
    await terminate();
    await check(1,'suspect');
    await check(2,'unreachable','opened');
    await boot();
    await check(3,'recovering');
    await check(4,'reachable','recovered');
  } finally {
    await terminate();
    rmSync(dir,{recursive:true,force:true});
  }
}
