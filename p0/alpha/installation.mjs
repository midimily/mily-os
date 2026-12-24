import {openSync,writeFileSync,fsyncSync,closeSync,unlinkSync,lstatSync,realpathSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {resolve,dirname} from 'node:path';
import {HostReceiver} from '../collector/receiver.mjs';
import {provisionHost,withHost,rotateHostKey} from '../collector/host-pool.mjs';
import {invalidate} from './recovery.mjs';
import {verifyRelease,checkState,read,lock,directory,demand} from './release.mjs';

function change(instance,exclusive,operation){
 directory(instance);
 const unlock=lock(instance,'activity',exclusive);
 try {
  const manifest=verifyRelease(read(resolve(instance,'current.json')).current);
  checkState(instance,manifest);
  invalidate(instance,manifest);
  return operation(manifest.betaTest?.multi===1);
 } finally {unlock();}
}
function localHost(instance,beta,id,fn){
 if(beta)return withHost(instance,id,fn);
 const receiver=new HostReceiver(resolve(instance,'receiver.sqlite'));
 try{return fn(receiver);}finally{receiver.close();}
}
function writeToken(instance,credentialPath,beta,fn){
 if(beta){
  const parent=dirname(credentialPath),stat=lstatSync(parent);
  demand(realpathSync(parent)===parent&&stat.isDirectory()&&stat.uid===process.getuid()&&
    !(stat.mode&0o077)&&!credentialPath.startsWith(instance+'/'),'External private directory required');
 }
 const fd=openSync(credentialPath,'wx',0o600);
 try{return fn(token=>{writeFileSync(fd,token);fsyncSync(fd);});}
 catch(e){unlinkSync(credentialPath);throw e;}
 finally{closeSync(fd);}
}

/** Fixed local operator command, never a public endpoint or Agent tool. Credential is written only to a new private file. */
export function installCollector(instance,spec,credentialPath,online=false){
 demand(Object.keys(spec).sort().join()==='businessId,environment,id,ttlMs','Invalid installation spec');
 return change(instance,!online,beta=>{
  demand(!online||beta,'Online onboarding requires Beta');
  const db=new DatabaseSync(resolve(instance,'identity.sqlite'),{readOnly:true});
  try{demand(db.prepare('SELECT 1 FROM businesses WHERE id=? AND environment=?').get(spec.businessId,spec.environment),'Unknown installation business');}
  finally{db.close();}
  writeToken(instance,credentialPath,beta,persist=>beta?provisionHost(instance,spec,persist):
    localHost(instance,false,spec.id,r=>r.provision(spec,persist)));
  return {installed:true,installationId:spec.id};
 });
}
export function rotateCollector(instance,id,credentialPath){
 return change(instance,true,beta=>{
  demand(beta,'Beta test instance required');
  return writeToken(instance,credentialPath,true,persist=>rotateHostKey(instance,id,persist));
 });
}
export function revokeCollector(instance,id){
 return change(instance,false,beta=>localHost(instance,beta,id,r=>{
  r.revoke(id);
  return {revoked:true};
 }));
}
export function configureApplication(instance,spec){
 demand(spec&&Object.keys(spec).sort().join()==='installationId,plan','Invalid application installation spec');
 return change(instance,true,beta=>localHost(instance,beta,spec.installationId,r=>{
  r.configureApplication(spec.installationId,spec.plan);
  return {configured:true};
 }));
}
