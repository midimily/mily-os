import test from 'node:test';
import assert from 'node:assert/strict';
import {authBody,changePassword} from '../p0/alpha/password.mjs';
import {AccessError} from '../p0/identity/policy.mjs';
import {candidate} from '../scripts/release/alpha/round.mjs';
import {validate,checkStop,replacement} from '../scripts/release/alpha/steady.mjs';

const body={passwordHash:'1'.repeat(64),newPasswordHash:'2'.repeat(64)};
test('account input accepts two different fixed hashes only, no subject or duplicate keys',()=>{
 const read=o=>authBody(Buffer.from(JSON.stringify(o)),true);
 assert.deepEqual(read(body),body);
 for(const value of [{...body,username:'other'},{...body,newPasswordHash:body.passwordHash},
   {...body,newPasswordHash:[body.newPasswordHash]},null,{...body,passwordHash:'x'},[]])
   assert.throws(()=>read(value),{status:400});
 assert.throws(()=>authBody(Buffer.from(JSON.stringify(body).replace('{','{"passwordHash":"x",')),true),{status:400});
 assert.throws(()=>authBody(Buffer.from(JSON.stringify(body)),false),{status:400});
});

function setup(){
 const log=[];
 const store={describeSession:()=>({subject:'operator',sessionRef:'ref'}),logoutAll(token,id,ref){
  assert.equal(token,'cookie');assert.equal(ref,'ref');assert.match(id,/^[0-9a-f-]{36}$/);log.push('revoked');
 }};
 const identity=async(path,input)=>{
  assert.equal(input.username,'operator');
  log.push(path);
  if(path==='/password-check'){assert(!('newPasswordHash' in input));return {checked:true};}
  assert.equal(input.newPasswordHash,body.newPasswordHash);return {changed:true};
 };
 const run=(fn=identity,token='cookie',ref='ref')=>changePassword(store,fn,token,ref,body,()=>log.push('clear'));
 return {store,run,identity,log};
}
test('password change rejects stale sessions and incorrect current password before revocation',async()=>{
 const {run,log}=setup();
 await assert.rejects(run(undefined,null),{status:401});
 await assert.rejects(run(undefined,'cookie','stale'),{status:401});
 await assert.rejects(run(async()=>{throw new AccessError(401,'invalid_login')}),{status:403});
 assert.deepEqual(log,[]);
});
test('rechecks session inside logout, revokes sessions before writing and never retries an uncertain result',async()=>{
 const {store,run,log,identity}=setup();
 assert.deepEqual(await run(),{changed:true});
 assert.deepEqual(log,['/password-check','revoked','clear','/password']);
 log.length=0;
 await assert.rejects(run(async(...args)=>{const data=await identity(...args);if(data.changed)throw Error();return data;}),{status:503});
 assert.deepEqual(log,['/password-check','revoked','clear','/password']);
 log.length=0;
 store.logoutAll=()=>{throw new AccessError(401,'session_changed')};
 await assert.rejects(run(),{status:401});
 assert.deepEqual(log,['/password-check']);
});
test('steady cutover requires an expired trial with a real receipt and a stopped, drained writer',()=>{
 const now=2000000,record={scope:'vite-ai/production',release:candidate,observedAt:now,
  streams:{host:{ageSeconds:20},application:{ageSeconds:22}},
  pilot:{state:'expired',revision:'1.0.0',generation:1,issuedAt:1000,committedAt:1020,expiresAt:1801000,
    lastReceivedMs:1100000,used:3,remaining:317}};
 const p=validate(record,now);
 const latest={ack:'stored',ackSeq:3,queued:0,failures:0,sqlFailures:0,halt:null,ackMs:p.lastReceivedMs+202};
 checkStop({stopped:true,latest},p);
 for(const patch of [{lastReceivedMs:null},{lastReceivedMs:p.expiresAt},{state:'configured'},{remaining:320}])
   assert.throws(()=>validate({...record,pilot:{...p,...patch}},now));
 assert.throws(()=>validate({...record,scope:'vite-ai/test'},now));
 assert.throws(()=>checkStop({stopped:false,latest},p));
 assert.throws(()=>checkStop({stopped:true,latest:{...latest,queued:1}},p));
});
test('SFTP rotation resumes a single unfinished file, refusing foreign contents',()=>{
 const a=n=>Buffer.from('a'+n),b=n=>Buffer.from('b'+n);
 assert.deepEqual(replacement(b,a,b),[]);
 assert.deepEqual(replacement(n=>n==='grant.json'?a(n):b(n),a,b),['grant.json']);
 assert.throws(()=>replacement(()=>Buffer.from('unrecognized'),a,b));
});

import {accountRelease,delivery} from '../scripts/release/alpha/round.mjs';
import {pairedReceipt} from '../scripts/release/alpha/steady.mjs';
test('E048 steady evidence must be new, matching, fresh, and free of pending work',()=>{
 const now=1797905566000;
 const b={release:accountRelease,scope:'vite-ai/production',observedAt:now-2000,pilot:{
  state:'configured',revision:'1.0.0',issuedAt:now-600000,committedAt:now-590000,
  expiresAt:now-600000+30*86400000,generation:2,used:1,remaining:319,lastReceivedMs:now-3100}};
 const s={active:true,latest:{ack:'stored',ackSeq:4,queued:0,failures:0,sqlFailures:0,halt:null,
   observedMs:now-4000,ackMs:now-3000}};
 assert.equal(pairedReceipt(b,s,now).sequence,4);
 assert.equal(delivery(b).received,true);
 for(const patch of [{ackSeq:3},{ackMs:now-25000},{queued:1},{halt:'clock'},{sqlFailures:1}])
  assert.throws(()=>pairedReceipt(b,{...s,latest:{...s.latest,...patch}},now));
 assert.throws(()=>pairedReceipt(b,{...s,active:false},now));
 assert.throws(()=>pairedReceipt(b,s,now+600000));
 b.pilot.lastReceivedMs=b.pilot.committedAt-1;
 assert.equal(delivery(b).received,false);
 assert.throws(()=>pairedReceipt(b,s,now));
});
