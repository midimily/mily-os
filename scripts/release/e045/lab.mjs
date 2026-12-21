import assert from 'node:assert/strict';
import {join} from 'node:path';
import {lstatSync,mkdirSync} from 'node:fs';
import {generateKeyPairSync} from 'node:crypto';
import {PlatformRegistry} from '../../../p0/platform/registry.mjs';
import {pilotScope} from '../../../p0/platform/production.mjs';
import {openActivation,digest} from '../../../p0/platform/activation.mjs';
import {stagePilot} from '../../../deploy/e039/provision.mjs';
import {senderEnvelope} from '../../../deploy/e039/handoff.mjs';
import {matchBatchReceipt} from '../../../tools/monitoring-kit/batch.mjs';
import {parseJson} from '../../../tools/monitoring-kit/input.mjs';
import {issuer} from '../e039/fixture.mjs';
import {offlineRelay} from '../e039/v17.mjs';
import {negativeCases,preparePeer} from './peer.mjs';

// The CLI can exercise only synthetic identities. The candidate public key is for
// comparison and handoff. Its private part is never opened by this program.
export async function rehearse(dir,revised=false) {
  const peer=join(dir,'sender');
  mkdirSync(peer,{mode:0o700});
  const {index,candidate,inventory,priorPem}=preparePeer(peer,revised);
  const owner=issuer(),pem=owner.pem,lifetime=3*86400000;
  const testPem=generateKeyPairSync('ed25519').publicKey.export({format:'pem',type:'spki'});
  const start=(Math.floor(Date.now()/86400000)+1)*86400000+10000;
  let now=start,registry,credentials,approval,previous,firstBytes,last,done=false,denials=0;
  let stored=0,duplicates=0,utcPoints;
  const first=owner.issue({lifetime});
  function plan() {return registry.collectorPlan(credentials.collector,pilotScope,approval);}
  function report(at){return registry.diagnostics(credentials.grant.reader,at,approval);}
  function rejectOld(old) {
    assert.throws(()=>registry.collectorPlan(old.collector,pilotScope,old.grant.approval),/unauthorized/);
    assert.throws(()=>registry.dashboard(old.grant.reader,now,old.grant.approval),/unauthorized/);
    assert.throws(()=>registry.accept(old.collector,last,now,old.grant.approval),/unauthorized/);
  }
  async function stage(action,next) {
    registry?.close();
    registry=null;
    const destination=join(dir,action);
    const result=await stagePilot({source:previous,destination,pem,grant:next?.grant,action});
    assert.equal(result.generation,{enroll:1,rotate:2,revoke:3}[action]);
    previous=destination;
    registry=new PlatformRegistry(join(destination,'platform.sqlite'),{clock:()=>now});
    if(credentials)rejectOld(credentials);
    if(!next){
      assert(!result.enabled&&!lstatSync(join(destination,'activation.json'),{throwIfNoEntry:false}));
      for(const role of ['collector','reader'])
        assert.equal(registry.grantHistory(pilotScope.installationId,role)[0].action,'revoke');
      return {revoked:true};
    }
    credentials=next;
    approval=openActivation(destination,pem,()=>now,'production').approval;
    assert.equal(plan().plan_revision,first.revision);
    return senderEnvelope({activation:next.grant,collector:next.collector,pem,testPem,active:plan(),now});
  }
  try {
    const envelope=await stage('enroll',first);
    if(revised)assert(priorPem);
    await offlineRelay(peer,{start,envelope,labPem:pem,priorPem},async msg=>{
      assert(!done);
      if(msg.op==='rotate'){
        assert.equal(stored,1);
        return stage('rotate',owner.issue({lifetime,revision:first.revision,now:Date.now()-1000}));
      }
      if(msg.op==='revoke'){
        assert.equal(stored,288);
        assert.equal(duplicates,1);
        utcPoints=report(now).utcPoints;
        assert.deepEqual(utcPoints,{used:288,limit:320,remaining:32});
        const view=registry.dashboard(credentials.grant.reader,now,approval);
        assert.equal(view.health,'unknown');
        assert.equal(view.checks.length,1);
        assert.equal(view.checks[0].quality,'partial');
        assert.equal(view.checks[0].value.lastSuccessAt,null);
        assert.equal(view.checks[0].value.backlog,2);
        assert.equal(report(now+900000).series[0].state,'expired');
        return stage('revoke');
      }
      if(msg.op==='done'){
        assert.deepEqual(msg,{op:'done',queries:288,queued:0,confirmed:288,halt:'denied',rejected:negativeCases});
        assert.equal(denials,1);
        done=true;
        return;
      }
      assert.equal(msg.op,'request');
      assert(msg.identity===digest(credentials.collector));
      assert(msg.now>=now&&msg.now-now<=300000);
      now=msg.now;
      if(msg.body===null){
        try{return plan();}
        catch(e){
          assert.equal(e.message,'unauthorized');
          assert.equal(previous,join(dir,'revoke'));
          denials++;
          return {denied:401};
        }
      }
      assert(Buffer.byteLength(msg.body)<=8192);
      const batch=parseJson(Buffer.from(msg.body));
      const ack=registry.accept(credentials.collector,batch,now,approval);
      matchBatchReceipt(batch,ack);
      last=batch;
      if(ack.status==='duplicate'){
        assert.equal(msg.body,firstBytes);
        assert.equal(report(now).utcPoints.used,1);
        duplicates++;
      } else {
        assert.equal(ack.sequence,++stored);
        assert.equal(now,start+(stored-1)*300000);
        assert.equal(batch.events[0].sample.observed_at,now);
        if(stored===1){firstBytes=msg.body;return {lost:true};}
      }
      return ack;
    },'v18');
    assert(done);
    return {candidate,index,inventory,simulation:{clock:'accelerated',transport:'local_pipe',database:'synthetic_source',
      deployedPinRejectedLabGrant:true,...(revised?{oldPemSubstitutionRejected:true,changedManifestRejected:true,
        rejectedBeforeSignature:negativeCases}:{}),
      temporaryIssuerOnly:true,stored,duplicates,utcPoints,
      rotated:true,oldIdentitiesRejected:true,expiredAfterSeconds:900,quality:'partial',queued:0,
      revoked:['collector','reader'],senderStoppedBeforeQuery:true}};
  } finally {registry?.close();}
}
