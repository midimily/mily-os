import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {mkdtempSync} from 'node:fs';
import {realpathSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {botReader} from '../../../tools/monitoring-kit/bot-reader.mjs';
import {reportBot} from '../../../tools/monitoring-kit/bot-sender.mjs';
import {botScope,botManifest} from '../../../tools/monitoring-kit/bot-source.mjs';
import {openBotQueue} from '../../../tools/monitoring-kit/bot-queue.mjs';
import {verifyBotGrant} from '../../../tools/monitoring-kit/bot-grant.mjs';
const now=1797469200015;
const read=file=>readFileSync(new URL(file,import.meta.url));
assert.equal(createHash('sha256').update(read('manifest.json')).digest('hex'),botManifest);
const plan=randomBytes(32).toString('hex'),token=randomBytes(32).toString('hex');
assert.throws(()=>verifyBotGrant({grant:{},token,pem:Buffer.from('invalid')}));
const grant={...botScope,manifestSha256:botManifest,plan,token,issuedAt:now-600000,expiresAt:now+300000};
const mask=process.umask(0o077),dir=mkdtempSync(join(realpathSync(tmpdir()),'e049-kit-'));
let queue=openBotQueue(dir,plan,{initialize:true}),posts=0,reads=0,original;
const opts={clock:()=>now,grant,admitted:()=>true,
  collect:botReader({tenants:['tenant'],ready:()=>true,
    business:{botMonitorDelivery:{findMany:async q=>{
      reads++;
      assert.equal(q.take,2001);
      assert.deepEqual(q.where.run.tenantId.in,['tenant']);
      assert.deepEqual(Object.keys(q.select).sort(),['createdAt','dispatchId','run','simulation','status']);
      return ['sent','failed','sending','sent'].map((status,i)=>({run:{tenantId:'tenant'},
        simulation:i===3,createdAt:new Date(now-1000),status,dispatchId:'dispatch-'+i}));
    }}},
    gateway:{wecomBotDispatch:{findMany:async q=>{
      assert.equal(q.where.id.in.length,3);
      assert.deepEqual(Object.keys(q.select).sort(),['id','simulation','status','tenantId']);
      return ['sent','failed'].map((status,i)=>({id:'dispatch-'+i,status,simulation:false,tenantId:'tenant'}));
    }}}
  }),
  transport:async(url,{body})=>{
    if(url.endsWith('/active'))return Response.json({format:1,project_key:'vite-ai',environment:'production',
      manifest_sha256:botManifest,plan_revision:plan,revision:'1.0.0',base_sha256:null,state:'active',reason:null});
    posts++;
    const b=JSON.parse(body);
    assert.deepEqual(b.events[0].sample.counts,{sent:1,failed:1,unknown:1});
    assert.doesNotMatch(body,/tenant|dispatch|chatId|content/);
    if(!original){original=body;throw Error('simulated_timeout');}
    assert.equal(body,original);
    return Response.json({status:'duplicate',sequence:1,stream_id:b.stream_id,plan_revision:plan});
  }};
try{
  await assert.rejects(reportBot({...opts,queue,admitted:()=>false}));
  await assert.rejects(reportBot({...opts,queue}),/simulated_timeout/);
  queue.close();queue=openBotQueue(dir,plan);
  assert.equal((await reportBot({...opts,queue})).status,'duplicate');
  assert.equal((await reportBot({...opts,queue})).status,'already_confirmed');
  assert.equal(posts,2);assert.equal(reads,1);
  console.log(JSON.stringify({offline:true,queries:reads,attempts:posts,externalRequests:0,confirmed:1}));
}finally{queue.close();process.umask(mask);rmSync(dir,{recursive:true,force:true});}
