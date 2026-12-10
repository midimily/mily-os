import test from 'node:test';
import assert from 'node:assert/strict';
import { bytes, MAX_BYTES, key, options, json, expiresAt, cursor, page } from '../p0/storage/core.js';

test('P0 storage preserves binary view boundaries and returns an owned copy', async()=>{
  const buffer=new Uint8Array([9,0,255,8]);
  const result=await bytes(buffer.subarray(1,3));
  buffer[1]=42;
  assert.deepEqual([...new Uint8Array(result)],[0,255]);
  assert.equal((await bytes(null)).byteLength,0);
});
test('oversized and failing streams reject and cancel instead of returning partial bytes',async()=>{
  let cancelled=false;
  const stream=new ReadableStream({start(c){c.enqueue(new Uint8Array(MAX_BYTES+1));},cancel(){cancelled=true;}});
  await assert.rejects(bytes(stream),/exceeds 1 MiB/);
  assert.equal(cancelled,true);
  await assert.rejects(bytes(new ReadableStream({start(c){c.enqueue(new Uint8Array([1]));c.error(new Error('source failed'));}})),/source failed/);
});
test('expiration rejects ambiguity, short TTLs and unsafe arithmetic',()=>{
  const now=1700000000123;
  assert.equal(expiresAt({expirationTtl:60},now),now+60000);
  assert.equal(expiresAt({expiration:1700000060},now),1700000060000);
  assert.equal(expiresAt({},now),null);
  for(const value of [{expirationTtl:59},{expirationTtl:Infinity},{expirationTtl:Number.MAX_SAFE_INTEGER},{expiration:1700000059},{expirationTtl:60,expiration:1700000060}]) assert.throws(()=>expiresAt(value,now));
});
test('pagination cursors are bound to server namespace, API kind and literal prefix',()=>{
  const token=cursor('kv:business-a','kv','中文%/','中文%/二');
  assert.deepEqual(page({prefix:'中文%/',cursor:token,limit:1},'kv:business-a','kv'),{prefix:'中文%/',after:'中文%/二',limit:1});
  assert.throws(()=>page({prefix:'中文%/',cursor:token},'kv:business-b','kv'),/scope/);
  assert.throws(()=>page({prefix:'中文%/',cursor:token},'kv:business-a','r2'),/scope/);
  assert.throws(()=>page({prefix:'another',cursor:token},'kv:business-a','kv'),/scope/);
  for(const value of [{cursor:'garbage'},{limit:0},{limit:1001},{prefix:null},{cursor:btoa('null')}]) assert.throws(()=>page(value,'kv:business-a','kv'));
});
test('keys and metadata enforce byte limits rather than character counts',()=>{
  assert.equal(key('中'.repeat(170),512),'中'.repeat(170));
  assert.throws(()=>key('中'.repeat(171),512));
  for(const name of ['',null,'.','..','nul\0suffix','\ud800']) assert.throws(()=>key(name));
  assert.throws(()=>json({value:'x'.repeat(16384)}));
  const circular={};circular.self=circular;
  assert.throws(()=>json(circular));
});
test('unsupported options are rejected explicitly',()=>{
  assert.throws(()=>options({onlyIf:{}},['metadata']),/Unsupported/);
  assert.throws(()=>options(null));
  assert.throws(()=>options([]));
});
