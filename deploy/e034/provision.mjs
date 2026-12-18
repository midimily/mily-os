// Run as the platform account, offline against a private staging copy.
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {approvalBytes,openActivation,verifyApproval} from '../../p0/platform/activation.mjs';
import {PlatformRegistry,schemaDigest} from '../../p0/platform/registry.mjs';
import {parseJson} from '../../tools/monitoring-kit/input.mjs';
import {claim,manifest,pin,policy,scope} from './policy.mjs';

function check(valid){if(!valid)throw Error('invalid_test_provisioning');}

export function permit(input,pem,now=Date.now()){
  check(input.length<=4096);
  const raw=parseJson(input),p=verifyApproval(raw,pem);
  check(approvalBytes(p).equals(approvalBytes(claim(p.issuedAt,raw.reader,p.collectorDigest)))&&
    now>=p.issuedAt&&now-p.issuedAt<900000);
  return raw;
}

export function stage(folder,raw,pem,proposal,action) {
  const id=scope.installationId,dbPath=join(folder,'platform.sqlite');
  const fresh=!existsSync(dbPath);
  check(['authorize-test','rotate-test','disable-test'].includes(action));
  const a=raw?.approval;
  check(proposal.manifest_sha256===manifest&&fresh===(action==='authorize-test'));
  const current=new Set();
  if(!fresh) {
    const source=new DatabaseSync(dbPath,{readOnly:true});
    try {
      source.exec('PRAGMA trusted_schema=OFF');
      check(schemaDigest(source)===PlatformRegistry.schemaDigest()&&
        source.prepare('PRAGMA quick_check').get().quick_check==='ok'&&
        !source.prepare('PRAGMA foreign_key_check').get());
      const plans=source.prepare("SELECT installation,sha,plan FROM e033_changes WHERE state='active'").all();
      check(plans.length===1&&plans[0].installation===id&&
        (action==='disable-test'||(plans[0].sha===manifest&&plans[0].plan===pin)));
      for(const r of source.prepare('SELECT role FROM e033_roles WHERE installation=?').all(id))current.add(r.role);
    } finally {source.close();}
  }
  const registry=new PlatformRegistry(dbPath,{testApproval:a});
  try {
    if(fresh){
      const keys=registry.enroll(policy);
      const pending=registry.propose(keys.publisher,proposal);
      check(registry.decide(keys.reviewer,pending.manifest_sha256,'approve').plan_revision===pin);
      for(const role of ['analyst','publisher','reviewer'])registry.revoke(id,role);
    } else for(const role of ['reader','collector']){
      if(action==='disable-test'){registry.revoke(id,role);continue;}
      const last=registry.grantHistory(id,role)[0];
      check(last&&a.issuedAt>last.issued);
      registry.issue(id,role,{action:current.has(role)?'rotate':'grant',generation:last.generation});
    }
    if(action==='disable-test')return {test:'disabled'};
    writeFileSync(join(folder,'activation.json'),JSON.stringify(raw),{flag:'wx',mode:0o600,flush:true});
    const active=openActivation(folder,pem);
    registry.resourceScope(raw.reader,active.approval);
    return {test:'approved',planRevision:pin,expiresAt:a.expiresAt,issuedAt:a.issuedAt};
  } finally {registry.close();}
}
