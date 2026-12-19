import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {HostReceiver} from '../p0/collector/receiver.mjs';
import {arrivalTracker} from '../p0/platform/history-runtime.mjs';

const at=Date.UTC(2026,11,18,0,0),minute=60000;
const source={id:'vite-ai-production-a',business:'vite-ai',environment:'production'};

test('E039-D only new, committed, in-scope receipts advance the inter-arrival clock',t=>{
  const dir=mkdtempSync(join(tmpdir(),'e039-arrival-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const seen=arrivalTracker();
  const receiver=new HostReceiver(join(dir,'receiver.sqlite'),(i,app,sample,now)=>seen.stored(i,app,now));
  t.after(()=>receiver.close());
  const token=receiver.provision({id:source.id,businessId:'vite-ai',environment:'production',ttlMs:180000});
  const packet={...JSON.parse(readFileSync('docs/integration/wire/host.json')),observed_at:at};
  assert.equal(receiver.accept(token,packet,at).status,'stored');
  assert.equal(receiver.accept(token,packet,at+179900).status,'duplicate');
  assert.throws(()=>receiver.accept(token,{...packet,observed_at:at+1},at+179999));
  for(const wrong of [{id:'other'},{business:'other'},{environment:'test'}])
    seen.stored({...source,...wrong},false,at+179999);
  assert.equal(seen.snapshot().lastHost,at);
  assert.equal(receiver.accept(token,{...packet,sequence:packet.sequence+1},at+180000).status,'stored');
  const snapshot=seen.snapshot();
  assert.deepEqual(snapshot.arrivalGaps.host,{endMs:at+180000,durationMs:180000});
  assert.equal(snapshot.lastApplication,null);
  assert.equal(snapshot.arrivalGaps.application,null);
  seen.stored(source,false,at+180001);
  assert.deepEqual(seen.snapshot().arrivalGaps,snapshot.arrivalGaps);
  seen.stored(source,false,at+170000);
  assert.equal(seen.snapshot().arrivalGaps.clockFault,true);
  assert.equal(seen.snapshot().lastHost,at+180001);
  assert.equal(snapshot.arrivalGaps.clockFault,false);
  assert.equal(arrivalTracker().snapshot().arrivalGaps.host,null);
});

test('E039-D minute samples can all be fresh while the callback records an exact 180s lapse',()=>{
  const seen=arrivalTracker(),tail=[];
  const now=at+minute*1440;
  // Last host packet one second before a tick, followed by 180s without a
  // commit. At the next three ticks the sample ages are 61s, 121s and 1s.
  seen.stored(source,false,now-181000);
  seen.stored(source,true,now-180999);
  for(let i=3;i>=0;i--){
    const stamp=now-i*minute;
    if(i===0){
      seen.stored(source,false,now-1000);
      seen.stored(source,true,now-1000);
    }
    const row=seen.snapshot();
    assert(stamp-row.lastHost<180000&&stamp-row.lastApplication<180000);
    tail.push(row);
  }
  assert.equal(tail.at(-1).arrivalGaps.application,null);
  const result=spawnSync('python3',['-I','-B','-c',[
    'import json,sys',
    'sys.path.insert(0,"deploy/e034")',
    'import worker',
    'tail=json.load(sys.stdin)',
    'now=tail[-1]["lastHost"]+1000',
    'rows=[]',
    'for i in range(1441):',
    '    t=now-(1440-i)*60000',
    '    r=dict(run="only",at=t,memory=1,receiver=1,pressure=False,lastHost=t,lastApplication=t,arrivalGaps=tail[0]["arrivalGaps"])',
    '    if i>=1437: r.update(tail[i-1437])',
    '    rows.append(r)',
    'print(json.dumps(worker.continuity(rows,now)))'
  ].join('\n')],{input:JSON.stringify(tail),encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const report=JSON.parse(result.stdout);
  assert.equal(report.state,'incomplete');
  assert.deepEqual(report.reasons,['lastHost_gap']);
  assert.equal(report.arrivalGaps.host.durationMs,180000);
  assert.equal(report.arrivalGaps.application,null);
});

test('E039-D offline report comparison and day-window failure cases',()=>{
  const result=spawnSync('python3',['-I','-B','scripts/release/e039/test_compare.py'],{encoding:'utf8',timeout:15000});
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stderr,/Ran [1-9]\d* tests/);
  assert.match(result.stderr,/\nOK\s*$/);
});
