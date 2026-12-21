// Only called with a disposable identity by the local browser test.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {root} from '../../lib/foundation.mjs';
import {senderEnvelope} from '../../../deploy/e039/handoff.mjs';
import {preparePeer,revisedSha} from './peer.mjs';

export async function submitFirst(context,active){
  const {production,owner,testKey,firstDir}=context;
  const {issuedAt,expiresAt}=production.grant.approval;
  assert.equal(expiresAt-issuedAt,1800000);
  const cwd=join(firstDir,'v181');
  mkdirSync(cwd,{mode:0o700});
  preparePeer(cwd,true);
  const envelope=senderEnvelope({activation:production.grant,collector:production.collector,
    pem:owner.pem,testPem:testKey,active});
  const result=await new Promise((resolve,reject)=>{
    const proc=execFile('python3',['-I','-B',join(root,'scripts/release/e045/https-first.py')],{
      cwd,timeout:15000,maxBuffer:16384,env:{PATH:process.env.PATH,LANG:'C.UTF-8',
        SSL_CERT_FILE:join(firstDir,'tls-cert.pem'),SSL_CERT_DIR:cwd}},
    (error,stdout)=>error?reject(error):resolve(stdout));
    proc.stdin.on('error',reject);
    proc.stdin.end(JSON.stringify({public:owner.pem.toString(),envelope}));
  });
  const {body,ack}=JSON.parse(result);
  assert.equal(body.plan_revision,active.plan_revision);
  assert.equal(body.events.length,1);
  assert.equal(body.events[0].resource_key,'wechat-execution');
  assert.equal(body.events[0].sample.last_success_at,null);
  assert.equal(ack.ackSeq,1);
  assert.equal(ack.ack,'stored');
  assert.equal(ack.queued,0);
  context.firstReceipt={sender:'v1.8.1',debSha256:revisedSha,windowMinutes:30,verifiedTls:true,stored:1,
    queued:ack.queued,guardSkipped:true,earlyRetryBlocked:true,source:'synthetic',issuer:'temporary'};
  return body;
}
