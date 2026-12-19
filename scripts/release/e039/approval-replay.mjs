// Three synthetic days. Only the new private temporary receiver can be rotated.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,realpathSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {HostReceiver} from '../../../p0/collector/receiver.mjs';
import {productRepository} from '../../../p0/alpha/overview.mjs';
import {readJson,root} from '../../lib/foundation.mjs';

process.umask(0o077);
const dir=mkdtempSync(join(realpathSync(tmpdir()),'e039-approval-'));
const path=join(dir,'receiver.sqlite');
const scope={businessId:'vite-ai',environment:'production'};
const start=Date.UTC(2026,11,1),id='vite-ai-production-a',total=4320;
const host=readJson('docs/integration/wire/host.json');
const app=readJson('docs/integration/wire/application.json');
const {application,policy}=readJson('config/products/vite-ai.plan.json').candidate;
const {serviceUnit,healthProfile,taskKey}=application;
const lab=`import sys,json,sqlite3,hashlib,gzip
from pathlib import Path
from contextlib import closing
sys.path.insert(0,sys.argv[1])
sys.path.insert(0,sys.argv[2])
import taskseries,rotate,continuous
path=Path.cwd()/"receiver.sqlite"
now=int(sys.argv[3])
folder=path.parent/"copies"
def measure():
    series=taskseries.measure(path,now,now-3*86400000)
    continuous.validate_series(series,now)
    assert series["rounds"]>=1440 and series["delayedRounds"]==0,series
    return series
before=measure()
with closing(sqlite3.connect(path)) as db:
    report=rotate.rotate(db,folder,lambda:2048*rotate.MIB)
    assert db.execute("PRAGMA quick_check").fetchone()==("ok",)
assert before==measure()
archives=rotate.files(folder)
for file in archives:
    raw=gzip.decompress(file.read_bytes())
    assert hashlib.sha256(raw).hexdigest() in file.name
    payload=json.loads(raw)
    assert len(payload["rows"])==720 and payload["scope"]=="vite-ai/production"
    if payload["channel"]=="application":
        assert all(json.loads(r[-1])["values"]["task"]["task_key"]=="approval-notice" for r in payload["rows"])
print(json.dumps(dict(retained=[report["hostRows"],report["applicationRows"]],
    files=len(archives),bytes=sum(f.stat().st_size for f in archives),rounds=before["rounds"],
    distinct=before["newSummaries"],threeNew=before["lastThreeAdvancing"],lastSeq=before["latest"]["sequence"])))`;
let receiver;
try {
  receiver=new HostReceiver(path);
  const token=receiver.provision({id,...scope,ttlMs:180000});
  receiver.configureApplication(id,{serviceUnit,healthProfile,taskKey,...policy});
  const rotations=[];
  for(let i=1;i<=total;i++){
    const ts=start+60000*i;
    host.observed_at=app.observed_at=ts;
    host.sequence=app.sequence=i;
    // A new summary every 61 seconds. Some minute reports reuse the last observation.
    const sampled=start+Math.floor((ts-start)/61000)*61000;
    Object.assign(app.values.task,{observed_at:sampled,last_heartbeat_at:sampled-9405,
      backlog:0,oldest_pending_age_seconds:0,last_success_at:null});
    assert.equal(receiver.accept(token,host,ts+1000).status,'stored');
    assert.equal(receiver.acceptApplication(token,app,ts+1250).status,'stored');
    if(i===3600||i===4320){
      const result=JSON.parse(execFileSync('python3',['-I','-B','-c',lab,join(root,'scripts/release/e039'),
        join(root,'deploy/e031'),String(ts+1600)],{cwd:dir}));
      assert.deepEqual(result.retained,[2880,2880]);
      assert.equal(result.files,2*(rotations.length+1));
      assert.equal(result.lastSeq,i);
      assert(result.distinct<result.rounds);
      // At minute 3600 the most recent 61s boundary was also used by minute 3599.
      assert.equal(result.threeNew,i===4320);
      rotations.push(result);
      assert.equal(receiver.acceptApplication(token,app,ts+1800).status,'duplicate');
      const view=productRepository(receiver).read(scope,ts+2000);
      assert.equal(view.coverage.fresh,10);
      assert.equal(view.health,'unknown');
    }
  }
  console.log(JSON.stringify({synthetic:true,rowsPerStream:total,rotations,storageBytes:statSync(path).size,
    productionVerified:false,capacityValidated:false}));
} finally {
  receiver?.close();
  rmSync(dir,{recursive:true,force:true});
}
