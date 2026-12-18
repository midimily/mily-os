// Isolated synthetic test, no remote target or product access. A simulated minute
// is one ingestion tick. The heartbeat, run duration and resource readings use real time.
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,statSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import {PlatformRegistry} from '../p0/platform/registry.mjs';
import {snapshotPlatform,restorePlatform} from '../p0/platform/recovery.mjs';
import {startPulse} from '../p0/platform/self-check.mjs';
import {createProposal} from '../tools/monitoring-kit/exchange.mjs';

const profiles={quick:[300,0],accelerated:[4320,40],day:[1441,60000]};
const profile=process.argv[2]??'quick';
assert(Object.hasOwn(profiles,profile) && process.argv.length<=3,'Use quick, accelerated or day');
const [steps,pace]=profiles[profile];
const here=new URL('../docs/integration/',import.meta.url);
const candidate=createProposal('test','-',new URL('examples/vite-ai.manifest.json',here).pathname);
const body=JSON.parse(readFileSync(new URL('wire/batch.json',here)));
const cap=name=>{try{return readFileSync('/sys/fs/cgroup/'+name,'utf8').trim()}catch{return null}};
const resources=()=>Object.fromEntries(['memory.max','memory.current','memory.peak','memory.swap.max','memory.events','cpu.max','cpu.stat'].map(k=>[k,cap(k)]));
const startLimits=resources();
process.umask(0o077);
const dir=mkdtempSync(join(realpathSync(tmpdir()),'mily-soak-')),file=join(dir,'receiver.sqlite');
const start=performance.now(), cpu=process.cpuUsage();
let db=new PlatformRegistry(file);
let stop=()=>{};
try {
  const keys=db.enroll({businessId:'vite-ai',environment:'test',installationId:'synthetic',
    ttlMs:180000,maxSeries:8,maxDailyPoints:2000,sources:[
      {resource:'approval-notice',alias:'approval_summary',template:'task.v1',minimumSeconds:60},
      {resource:'approval-notice',alias:'notification_windows',template:'ratio.v1',minimumSeconds:900}
    ]});
  const p=db.propose(keys.publisher,candidate);
  body.plan_revision=db.decide(keys.reviewer,p.manifest_sha256,'approve').plan_revision;
  stop=startPulse(db);
  const first=Date.now(), events=body.events, latency=[];
  let snapshot,backupMs,duplicates=0,points=0,peakRss=0,initialSize,initialRss,beats=0;
  for(let i=0;i<steps;i++){
    if(pace) await delay(Math.max(0,start+i*pace-performance.now()));
    const t=performance.now(),now=first+i*60000;
    const task=events[0].sample,ratio=events[1].sample;
    task.observed_at=now;task.last_heartbeat_at=now-15000;
    ratio.observed_at=ratio.window_end=now;ratio.window_start=now-900000;
    body.events=i%15===0?events:[events[0]];
    body.sequence=i+1;
    assert.equal(db.accept(keys.collector,body,now).status,'stored');
    points+=body.events.length;
    if(i%10===0) {
      assert.equal(db.accept(keys.collector,body,now+5).status,'duplicate');
      duplicates++;
    }
    assert.equal(db.read(keys.reader,now+10).coverage.partial,2);
    assert.deepEqual(db.reception(keys.reader,now+10).blockers,[]);
    const monitor=db.selfCheck(keys.reader);
    assert.equal(monitor.status,'ready',monitor.reasons.join(','));
    beats=monitor.sequence;
    peakRss=Math.max(peakRss,process.memoryUsage.rss());
    if(i===149){
      initialSize=statSync(file).size;initialRss=process.memoryUsage.rss();
      const saving=performance.now();
      snapshot=await snapshotPlatform(file,dir);
      backupMs=Math.round(performance.now()-saving);
    }
    latency.push(performance.now()-t);
    if(i%600===599) console.error(JSON.stringify({step:i+1,beats,peakRss,bytes:statSync(file).size}));
  }
  stop();
  if(pace) assert(beats>=Math.floor((performance.now()-start)/30000 * 0.95));
  db.close();
  const after=statSync(file).size;
  const audit=new DatabaseSync(file,{readOnly:true});
  const receipts=audit.prepare('SELECT count(*) n FROM e033_receipts').get().n;
  assert.equal(receipts,64);
  assert.equal(audit.prepare('SELECT count(*) n FROM e033_latest').get().n,2);
  assert.equal(audit.prepare('PRAGMA quick_check').get().quick_check,'ok');
  audit.close();
  const isolated=await restorePlatform(snapshot.dir,snapshot.pin,dir);
  const copy=new DatabaseSync(join(isolated.dir,'platform.sqlite'),{readOnly:true});
  try {
    assert.equal(copy.prepare('SELECT max(seq) AS n FROM e033_receipts').get().n,150);
    assert.equal(copy.prepare('SELECT count(*) AS n FROM e033_latest').get().n,2);
    assert.equal(copy.prepare('SELECT count(*) AS n FROM e033_roles').get().n,0);
  } finally {copy.close();}
  db=new PlatformRegistry(file);
  assert.equal(db.accept(keys.collector,body,first+steps*60000).status,'duplicate');
  latency.sort((a,b)=>a-b);
  const elapsedMs=Math.round(performance.now()-start),cost=process.cpuUsage(cpu);
  console.log(JSON.stringify({profile,platform:process.platform,arch:process.arch,node:process.version,
    elapsedMs,steps,logicalMinutes:steps-1,points,duplicates,beats,receipts,reopenRetry:'duplicate',
    backupMs,restoredThrough:150,restoreMs:isolated.elapsedMs,initialSize,finalSize:after,initialRss,peakRss,cpuMs:Math.round((cost.user+cost.system)/1000),
    p95Ms:+latency[Math.floor(steps*.95)].toFixed(2),maxMs:+latency.at(-1).toFixed(2),
    startLimits,endLimits:resources(),capacityValidated:false}));
} finally {stop();if(db.isOpen!==false) db.close();rmSync(dir,{recursive:true,force:true});}
