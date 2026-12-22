// Prepare a NEW private directory offline. No network or live directory switch.
// Only the public verifier and collector digest reach the platform installer.
import {mkdirSync,writeFileSync,chmodSync,realpathSync,lstatSync} from 'node:fs';
import {DatabaseSync,backup} from 'node:sqlite';
import {join} from 'node:path';
import {openActivation,verifyApproval} from '../../p0/platform/activation.mjs';
import {readPrivate} from '../../p0/platform/private-file.mjs';
import {botScope,botManifest} from '../../tools/monitoring-kit/bot-source.mjs';
import {checkPilotStore,pilotManifest,pilotPolicy,pilotScope,checkBotStore,botPolicy} from '../../p0/platform/production.mjs';
import {PlatformRegistry,schemaDigest} from '../../p0/platform/registry.mjs';
import {createProposal} from '../../tools/monitoring-kit/exchange.mjs';
import {fileURLToPath} from 'node:url';

const manifest=fileURLToPath(new URL('../../docs/integration/e039/manifest.json',import.meta.url));
const botFile=fileURLToPath(new URL('../../docs/integration/e049/manifest.json',import.meta.url));
function check(ok){if(!ok)throw Error('invalid_production_provisioning');}

async function snapshot(source,target,pem,bot) {
  const path=join(source,'platform.sqlite');
  for(const file of [source,path]){
    const st=lstatSync(file);
    check(realpathSync(file)===file&&st.uid===process.getuid()&&!(st.mode&0o077)&&
      (file===source?st.isDirectory():st.isFile()&&st.nlink===1&&st.size<=64*1024*1024));
  }
  const existing=verifyApproval(readPrivate(join(source,'activation.json')),pem,'production',bot);
  const db=new DatabaseSync(path,{readOnly:true});
  try {
    db.exec('PRAGMA trusted_schema=OFF;PRAGMA query_only=ON;BEGIN');
    check(schemaDigest(db)===PlatformRegistry.schemaDigest()&&
      db.prepare('PRAGMA quick_check').get().quick_check==='ok'&&!db.prepare('PRAGMA foreign_key_check').get());
    (bot?checkBotStore:checkPilotStore)(db,existing);
    await backup(db,target);
    chmodSync(target,0o600);
  } finally {db.close();}
  return existing;
}

export const stagePilot=options=>stage(options,false);
export const stageBot=options=>stage(options,true);
async function stage({source,destination,pem,grant,action},bot) {
  const id=(bot?botScope:pilotScope).installationId;
  check(['enroll','rotate','revoke'].includes(action)&&Boolean(source)===(action!=='enroll'));
  const enabled=action!=='revoke';
  check(enabled===Boolean(grant));
  const a=enabled?verifyApproval(grant,pem,'production',bot):undefined;
  const now=Date.now();
  if(a)check(a.issuedAt<=now&&now-a.issuedAt<900000&&a.expiresAt>now);
  mkdirSync(destination,{mode:0o700});
  check(realpathSync(destination)===destination);
  const path=join(destination,'platform.sqlite');
  const previous=source?await snapshot(source,path,pem,bot):null;
  if(a&&previous)check(a.issuedAt>previous.issuedAt&&a.planRevision===previous.planRevision&&
    new Set([a.collectorDigest,a.readerDigest,previous.collectorDigest,previous.readerDigest]).size===4);
  const registry=new PlatformRegistry(path,{productionApproval:a});
  try {
    if(action==='enroll'){
      const proposal=bot?
        (typeof MILY_BOT_PROPOSAL==='undefined'?createProposal('production','-',botFile):MILY_BOT_PROPOSAL):
        typeof MILY_PRODUCTION_PROPOSAL==='undefined'?createProposal('production','-',manifest):MILY_PRODUCTION_PROPOSAL;
      check(proposal.manifest_sha256===(bot?botManifest:pilotManifest));
      const keys=registry.enroll(bot?botPolicy():pilotPolicy());
      const pending=registry.propose(keys.publisher,proposal);
      check(registry.decide(keys.reviewer,pending.manifest_sha256,'approve').plan_revision===a.planRevision);
      for(const role of ['publisher','reviewer','analyst'])registry.revoke(id,role);
    } else {
      for(const role of ['collector','reader']){
        const [prior]=registry.grantHistory(id,role);
        if(enabled)registry.issue(id,role,{action:'rotate',generation:prior.generation});
        else check(registry.revoke(id,role)===1);
      }
    }
    const generation=registry.grantHistory(id,'collector')[0].generation;
    if(enabled){
      writeFileSync(join(destination,'activation.json'),JSON.stringify(grant),{flag:'wx',mode:0o600,flush:true});
      const active=openActivation(destination,pem,Date.now,'production',bot);
      registry.resourceScope(grant.reader,active.approval);
    }
    return {action,installationId:id,generation,enabled,switched:false,reported:false};
  } finally {registry.close();}
}
