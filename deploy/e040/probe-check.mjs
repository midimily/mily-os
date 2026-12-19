// Offline self-test, never uses the field DB, real relays or DNS.
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {Observer,observerHealth,readIncidentTimeline,GAP} from '../../p0/platform/observer.mjs';
const dir=mkdtempSync(join(tmpdir(),'mily-observer-')),file=join(dir,'test.sqlite');
try {
  const at=n=>1700000000000+60000*n;
  const view=t=>observerHealth(readIncidentTimeline(file,'entry',t));
  const watch=new Observer(file,'entry');
  try {
    assert.equal(view(at(0)).observer,'not_started');
    watch.record('https_failed',at(1));
    assert.deepEqual(view(at(1)).issues,['entry_suspect']);
    watch.record('deadline',at(2));
    assert.equal(view(at(2)).openIncident,true);
    assert.equal(view(at(2)).notifications,null);
    watch.record('page_match',at(3));
    watch.record('page_match',at(4));
    assert.deepEqual(view(at(4)).issues,[]);
    assert.equal(view(at(4)+GAP).observer,'stale');
    assert.equal(view(at(4)+GAP).reachability,'unknown');
  } finally {watch.close();}
  console.log(JSON.stringify({mode:'offline',observer:'verified',externalRequests:0,fieldHealth:'unknown'}));
} finally {rmSync(dir,{recursive:true,force:true});}
