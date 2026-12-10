import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { POLICY,parseExecution,parseStatus,readLimited } from '../p0/executor/protocol.mjs';

test('executor: caller cannot supply bindings, paths or resource overrides',()=>{
 for(const value of [null,[],{},{code:3},{code:' '},{code:'x',env:{}},{code:'x',cpuMs:0},{code:'x',path:'/tmp/a'}])assert.throws(()=>parseExecution(value),/INVALID_EXECUTION/);
 assert.equal(parseExecution({code:'export default async function(){}'}),'export default async function(){}');
});
test('executor: input ceiling counts UTF-8 bytes, not JS string length',()=>{
 assert.equal(parseExecution({code:'x'.repeat(POLICY.codeBytes)}).length,POLICY.codeBytes);
 assert.throws(()=>parseExecution({code:'米'.repeat(Math.floor(POLICY.codeBytes/3)+1)}),/INVALID_EXECUTION/);
});
test('executor: missing or malformed memory measurements cannot become healthy zero',()=>{
 assert.equal(parseStatus('Name:\tworkerd\nVmRSS:\t12345 kB\n'),12345*1024);
 for(const text of ['', 'VmRSS: unknown kB','VmRSS: -1 kB','VmRSS: 9999999999999999999999 kB'])assert.throws(()=>parseStatus(text),/RESOURCE_UNAVAILABLE/);
});
test('executor: streamed payload limit applies across chunks and byte boundaries',async()=>{
 const bytes=Buffer.from('米立');assert.equal(await readLimited(Readable.from([bytes.subarray(0,2),bytes.subarray(2)]),6),'米立');
 await assert.rejects(readLimited(Readable.from([Buffer.alloc(3),Buffer.alloc(4)]),6),/INPUT_LIMIT/);
});
