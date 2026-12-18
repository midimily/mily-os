// Isolated transport test. Override both DNS and connection target with a local
// TLS listener. No external network request or production configuration.
import {createServer,request} from 'node:https';
import {once} from 'node:events';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
import {Observer} from '../p0/platform/observer.mjs';
import {relay} from '../p0/platform/notifications.mjs';

process.umask(0o077);
const dir=mkdtempSync(join(tmpdir(),'mily-channels-'));
let server;
try {
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-keyout','key',
    '-out','cert','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost'],{cwd:dir,stdio:'ignore'});
  const cert=readFileSync(join(dir,'cert')),events=[];
  const channels=Object.fromEntries(['primary','backup'].map(name=>[name,{
    origin:'https://'+name+'.invalid',token:randomBytes(32).toString('hex')}]));
  server=createServer({cert,key:readFileSync(join(dir,'key'))},async(req,res)=>{
    const chunks=[];
    for await(const chunk of req) chunks.push(chunk);
    const event=JSON.parse(Buffer.concat(chunks)),channel=req.headers['x-test-channel'];
    assert.equal(req.method,'POST');
    assert.equal(req.url,'/v1/platform-events');
    assert.equal(req.headers.authorization,'Bearer '+channels[channel].token);
    assert.equal(req.headers['idempotency-key'],event.id);
    events.push({channel,id:event.id,action:event.action});
    res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify({id:channel==='primary'?'wrong-id':event.id,accepted:true}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const deliver=relay(channels,(url,opts,onResponse)=>{
    const target=new URL(url);
    return request({...opts,hostname:'127.0.0.1',port:server.address().port,path:target.pathname,ca:cert,
      servername:'localhost',headers:{...opts.headers,'x-test-channel':target.hostname.split('.')[0]}},onResponse);
  });
  const watcher=new Observer(':memory:','entry',{notifications:true});
  try {
    const start=Date.now();
    for(const [i,result] of ['deadline','deadline','page_match','page_match'].entries()) {
      watcher.record(result,start+i*60000);
      await watcher.flush(deliver,start+i*60000);
    }
    assert.deepEqual(events.map(e=>[e.channel,e.action]),[['primary','opened'],['backup','opened'],['backup','recovered']]);
    assert.equal(events[0].id,events[1].id);
    assert.equal(watcher.status(start+180000).notification.state,'accepted');
    console.log(JSON.stringify({transport:'loopback_https',primary:'ack_id_mismatch',backup:['opened','recovered'],
      sameIncident:events[2].id.split('.')[0]===events[0].id.split('.')[0],external:false}));
  } finally {watcher.close();}
} finally {
  server?.close();
  rmSync(dir,{recursive:true,force:true});
}
