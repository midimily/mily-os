import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,realpathSync,readFileSync,rmSync,writeFileSync,copyFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {HostReceiver} from '../p0/collector/receiver.mjs';
import * as archive from '../p0/collector/rotation.mjs';
import {openHostPool,provisionHost,withHost,rotateHostKey,verifyHostStores} from '../p0/collector/host-pool.mjs';
import {createControl,invalidate,claim,seal} from '../p0/alpha/recovery.mjs';
import {hash} from '../p0/alpha/release.mjs';

const sample=JSON.parse(readFileSync('docs/integration/wire/host.json'));
const scope={businessId:'demo-queue',environment:'test'};
const spec=(id,s=scope)=>({...s,id,ttlMs:180000});
const at=sample.observed_at;
function setup(t){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'mily-coexistence-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return root;
}
function install(instance,id,s){
  let key;
  provisionHost(instance,spec(id,s),value=>{key=value;});
  return key;
}

test('host selection requires a matching product, environment and installation, even for identical sequences',t=>{
  const root=setup(t);
  const second={...scope,environment:'staging'},other={...scope,businessId:'another'};
  const a=install(root,'first'),b=install(root,'second'),c=install(root,'third',second),d=install(root,'fourth',other);
  assert.throws(()=>install(root,'first',other),/installation_exists/);
  assert.throws(()=>install(root,'bad',{...scope,environment:'production'}));
  const pool=openHostPool(root);
  t.after(()=>pool.close());
  assert.deepEqual(pool.list(scope).map(x=>x.id),['first','second']);
  assert.throws(()=>pool.select(scope),e=>e.status===409);
  assert.throws(()=>pool.select(second,'first'),e=>e.status===404);
  assert.throws(()=>pool.select(other,'second'),e=>e.status===404);
  for(const [i,key] of [a,b,c,d].entries()){
    const batch={...sample,values:{...sample.values,cpu:i/10}};
    assert.equal(pool.accept(key,batch).status,'stored');
    assert.equal(pool.accept(key,batch).status,'duplicate');
  }
  const cpu=(s,id)=>pool.select(s,id).read(s,at).checks[0].value;
  assert.deepEqual([cpu(scope,'first'),cpu(scope,'second'),cpu(second),cpu(other)],[0,.1,.2,.3]);
  withHost(root,'first',r=>r.revoke('first'));
  assert.throws(()=>pool.accept(a,sample),e=>e.status===401);
  assert.equal(cpu(scope,'first'),null);
  assert.equal(cpu(scope,'second'),.1);
  assert.throws(()=>rotateHostKey(root,'first',()=>{}),/installation_revoked/);
  assert.throws(()=>rotateHostKey(root,'second',()=>{throw Error('persistence_failure');}),/persistence_failure/);
  assert.equal(pool.authenticate(b),'second');
  assert.equal(pool.accept(b,{...sample,sequence:2}).status,'stored');
});

test('bounded host archives retain the live observation, fence evicted sequences and reject stream overflow',t=>{
  let callbacks=0;
  const r=new HostReceiver(':memory:',()=>callbacks++,archive);
  t.after(()=>r.close());
  const key=r.provision(spec('demo'));
  const point=sequence=>({...sample,sequence,observed_at:sequence===1?at:at-10000+sequence});
  for(let n=1;n<=8193;n++)assert.equal(r.accept(key,point(n),at).status,'stored');
  const stats=r.arrivals(scope).host;
  assert.equal(stats.archive.blocks,12);
  assert.equal(stats.archive.pruned,1536);
  assert.equal(stats.rows+stats.archive.archived+stats.archive.pruned,8193);
  assert.equal(r.read(scope,at).checks[0].observedAt,at);
  assert.equal(r.accept(key,point(1),at).status,'duplicate');
  assert.equal(r.accept(key,point(5000),at).status,'duplicate');
  assert.throws(()=>r.accept(key,{...point(5000),observed_at:at},at),/sample_conflict/);
  assert.throws(()=>r.accept(key,point(2),at),/sequence_too_old/);
  assert.equal(callbacks,8193);
  for(let n=1;n<32;n++)r.accept(key,{...sample,stream_id:n.toString(16).padStart(32,'0')},at);
  assert.throws(()=>r.accept(key,{...sample,stream_id:'f'.repeat(32)},at),e=>e.status===429);
  assert.equal(r.accept(key,point(8194),at).status,'stored');
});

test('an archive failure rolls back all moves and withholds the receipt, corrupt blocks fail cold verification',t=>{
  const root=setup(t),key=install(root,'first'),file=join(root,'hosts/first.sqlite');
  const db=new DatabaseSync(file);
  try{
    withHost(root,'first',r=>{
      for(let sequence=1;sequence<=1024;sequence++)r.accept(key,{...sample,sequence},at);
      db.exec("CREATE TRIGGER no_archive BEFORE INSERT ON host_receipts BEGIN SELECT RAISE(ABORT,'blocked'); END");
      const next={...sample,sequence:1025};
      assert.throws(()=>r.accept(key,next,at),/blocked/);
      assert.equal(r.arrivals(scope).host.rows,1024);
      assert.equal(r.arrivals(scope).host.archive.blocks,0);
      db.exec('DROP TRIGGER no_archive');
      assert.equal(r.accept(key,next,at).status,'stored');
      assert.equal(r.accept(key,sample,at).status,'duplicate');
    });
    verifyHostStores(root);
    db.exec("UPDATE host_blocks SET body=x'00'");
    assert.throws(()=>verifyHostStores(root),/invalid_archive/);
  } finally {db.close();}
});

test('a cold checkpoint cannot reactivate an old instance or be claimed twice',t=>{
  const root=setup(t),source=join(root,'original'),copy=join(root,'copy');
  mkdirSync(source);mkdirSync(copy);
  createControl(source);
  copyFileSync(join(source,'recovery.json'),join(copy,'recovery.json'));
  const file=join(copy,'snapshot.json'),m={betaTest:{multi:1}};
  writeFileSync(file,'{}');
  seal(source,copy);
  invalidate(source,m);
  assert.throws(()=>claim(copy,hash(file)),/Stale/);
  seal(source,copy);
  assert.throws(()=>claim(copy,'0'.repeat(64)),/Stale/);
  claim(copy,hash(file));
  assert.throws(()=>claim(copy,hash(file)),/Stale/);
  assert.throws(()=>invalidate(source,m),/retired/);
  invalidate(copy,m);
});
