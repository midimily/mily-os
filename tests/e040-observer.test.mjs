import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,existsSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Observer,readIncidentTimeline,GAP,INTERVAL} from '../p0/platform/observer.mjs';

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'mily-events-')),file=join(dir,'entry.sqlite');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return file;
}

test('E040 timeline correlates separate opening and recovery ACKs across restart, without touching the db', async t=>{
  const file=fixture(t), at=n=>1700000000000+n*INTERVAL;
  const view=n=>readIncidentTimeline(file,'entry',at(n));
  assert.throws(()=>view(0));
  assert.equal(existsSync(file),false);
  const watch=new Observer(file,'entry',{notifications:true});
  watch.record('deadline',at(0));
  assert.equal(view(0).incidents.length,0);
  const id=watch.record('https_failed',at(1)).event.id;
  assert.equal(view(1).incidents[0].opened.delivery.state,'pending');
  await watch.flush(channel=>channel==='backup',at(1));
  watch.close();
  const second=new Observer(file,'entry',{notifications:true});
  second.record('page_match',at(2));
  assert.equal(view(2).reachability,'recovering');
  second.record('observer_error',at(3));
  assert.equal(view(3).reachability,'unknown');
  second.record('page_match',at(4));
  assert.equal(view(4).incidents[0].state,'open');
  second.record('page_match',at(5));
  for(const minute of [5,6,8]) await second.flush(()=>false,at(minute));
  second.close();
  const before=readFileSync(file);
  const snapshot=view(5),[pair]=snapshot.incidents;
  assert.equal(pair.incident,id);
  assert.equal(pair.state,'recovered');
  assert.equal(pair.confirmationSpanMs,4*INTERVAL);
  assert.deepEqual(pair.opened.delivery,{state:'accepted',channel:'backup',attempts:1});
  assert.equal(pair.recovered.delivery.state,'unconfirmed');
  assert.equal(snapshot.businessHealth,'unknown');
  assert.equal(view(4).observer,'clock_skew');
  assert.equal(view(4).reachability,'unknown');
  assert.equal(readIncidentTimeline(file,'entry',at(5)+GAP).reachability,'unknown');
  assert.deepEqual(readFileSync(file),before);
});

test('E040 timeline never pairs across targets or invents an opening time beyond retention',t=>{
  const file=fixture(t);
  const a=new Observer(file,'entry'),b=new Observer(file,'loopback');
  let now=1700000000000;
  b.record('pulse_stalled',now);
  const other=b.record('pulse_stalled',now+INTERVAL).incident;
  for(let i=0;i<130;i++) a.record(i%4<2?'deadline':'page_match',now+=INTERVAL);
  a.close();b.close();
  const snapshot=readIncidentTimeline(file,'entry',now);
  assert.equal(snapshot.transitions,64);
  assert.equal(snapshot.incidents.length,33);
  assert.equal(snapshot.incidents[0].state,'open');
  assert.equal(snapshot.incidents[0].opened.delivery.state,'not_observed');
  assert.equal(snapshot.incidents.at(-1).state,'incomplete');
  assert.equal(snapshot.incidents.at(-1).confirmationSpanMs,null);
  assert.equal(JSON.stringify(snapshot).includes(other),false);
  assert.throws(()=>readIncidentTimeline(file,'other',now),/invalid_target/);
});
