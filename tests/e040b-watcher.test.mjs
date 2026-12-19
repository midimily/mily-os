import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {Observer,readIncidentTimeline,observerHealth} from '../p0/platform/observer.mjs';
import {root} from '../scripts/lib/foundation.mjs';

function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'watch-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'watch.sqlite');
  const at=n=>1700000000000+n*60000;
  return {file,at,health:i=>observerHealth(readIncidentTimeline(file,'entry',at(i)))};
}

test('E040-B switching to notifications during an open watch-only incident cannot emit an orphan recovery',async t=>{
  const {file,at,health}=setup(t);
  const passive=new Observer(file,'entry');
  passive.record('deadline',at(0));
  passive.record('deadline',at(1));
  assert.equal(health(1).notifications,null);
  passive.close();
  const active=new Observer(file,'entry',{notifications:true});
  try {
    active.record('page_match',at(2));
    active.record('page_match',at(3));
    let calls=0;
    assert.equal(await active.flush(()=>{calls++;return true;},at(3)),null);
    assert.equal(calls,0);
    assert.equal(health(3).channelReadiness,'not_checked');
    assert.equal(health(3).businessHealth,'unknown');
  } finally {active.close();}
});

test('E040-B a fresh probe does not mask lost or unacknowledged deliveries',async t=>{
  const {file,at,health}=setup(t);
  const watch=new Observer(file,'entry',{notifications:true});
  try {
    watch.record('deadline',at(0));
    watch.record('https_failed',at(1));
    assert.equal(health(1).notifications.pendingSince,at(1));
    await watch.flush(()=>false,at(1));
    watch.record('page_match',at(2));
    await watch.flush(()=>false,at(2));
    watch.record('page_match',at(3));
    assert.equal(health(3).reachability,'reachable');
    assert.equal(health(3).notifications.pending,2);
    await watch.flush(()=>false,at(4));
    await watch.flush(()=>true,at(4));
    assert.deepEqual(health(4).issues,['notification_unconfirmed']);
    assert.equal(health(5).observer,'stale');
    assert.equal(health(5).reachability,'unknown');
  } finally {watch.close();}
});

test('E040-B default unit cannot load a relay key. Only the optional drop-in selects delivery',()=>{
  const service=readFileSync(join(root,'deploy/e040/mily-observer.service'),'utf8');
  assert.match(service,/ExecStart=.* resident-watch$/m);
  assert.doesNotMatch(service,/LoadCredential/);
  assert.match(service,/MemoryMax=128M/);
  const dropin=readFileSync(join(root,'deploy/e040/notify.conf'),'utf8');
  assert.match(dropin,/LoadCredential=channels:/);
  assert.match(dropin,/ExecStart=.* resident$/m);
});
