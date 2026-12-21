// Ephemeral credentials only. No reads from developer key directories.
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {join} from 'node:path';
import {approvalBytes,digest} from '../../../p0/platform/activation.mjs';
import {PlatformRegistry} from '../../../p0/platform/registry.mjs';
import {pilotAudience,pilotManifest,pilotScope} from '../../../p0/platform/production.mjs';
import {stagePilot} from '../../../deploy/e039/provision.mjs';
import {installTest} from './test-install.mjs';

const key=()=>randomBytes(32).toString('hex');
export function issuer(){
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  return {
    pem:publicKey.export({type:'spki',format:'pem'}),
    issue({revision=key(),collector=key(),reader=key(),now=Date.now()-10000,lifetime=86400000}={}){
      const approval={format:1,audience:pilotAudience,...pilotScope,subject:'operator',resources:['wechat-execution'],
        manifestSha256:pilotManifest,planRevision:revision,collectorDigest:digest(collector),readerDigest:digest(reader),
        issuedAt:now,expiresAt:now+lifetime};
      const signature=sign(null,approvalBytes(approval,'production'),privateKey).toString('base64');
      return {collector,revision,grant:{approval,signature,reader}};
    }
  };
}

export async function pair(dir,testManifest,lifetime) {
  const owner=issuer(),production=owner.issue({lifetime}),destination=join(dir,'resources-production');
  const test=installTest(dir);
  if(testManifest){
    const db=new PlatformRegistry(join(dir,'resources/platform.sqlite'));
    let active;
    try{
      active=db.collectorPlan(test.testToken,{businessId:'vite-ai',environment:'test',installationId:'vite-ai-test-e034'});
    }finally{db.close();}
    Object.assign(test,test.change(active,testManifest));
  }
  await stagePilot({destination,pem:owner.pem,action:'enroll',grant:production.grant});
  return {...test,production,owner,destination};
}

export function sample(plan,now=Date.now(),sequence=1){
  return {schema_version:2,plan_revision:plan,stream_id:'b'.repeat(32),sequence,events:[{
    definition_id:'wechat_execution',definition_version:'1.0.0',resource_key:'wechat-execution',
    sample:{schema_version:1,task_key:'wechat-execution',observed_at:now,last_heartbeat_at:now-5000,
      last_success_at:null,backlog:2,oldest_pending_age_seconds:86}}]};
}
