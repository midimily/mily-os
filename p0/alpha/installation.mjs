import {openSync,writeFileSync,fsyncSync,closeSync,unlinkSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {resolve} from 'node:path';
import {HostReceiver} from '../collector/receiver.mjs';
import {verifyRelease,checkState,read,lock,directory,demand} from './release.mjs';
/** Fixed local operator command, never a public endpoint or Agent tool. Credential is written only to a new private file. */
export function installCollector(instance,spec,credentialPath){
 directory(instance);demand(Object.keys(spec).sort().join()==='businessId,environment,id,ttlMs','Invalid installation spec');
 const unlock=lock(instance,'activity',true);try{
  checkState(instance,verifyRelease(read(resolve(instance,'current.json')).current));
  const db=new DatabaseSync(resolve(instance,'identity.sqlite'),{readOnly:true});
  try{demand(db.prepare('SELECT 1 FROM businesses WHERE id=? AND environment=?').get(spec.businessId,spec.environment),'Unknown installation business')}finally{db.close()}
  const fd=openSync(credentialPath,'wx',0o600);try{const receiver=new HostReceiver(resolve(instance,'receiver.sqlite'));try{receiver.provision(spec,token=>{writeFileSync(fd,token);fsyncSync(fd)})}finally{receiver.close()}}catch(e){unlinkSync(credentialPath);throw e}finally{closeSync(fd)}
  return{installed:true,installationId:spec.id};
 }finally{unlock()}
}
export function revokeCollector(instance,id){directory(instance);checkState(instance,verifyRelease(read(resolve(instance,'current.json')).current));const receiver=new HostReceiver(resolve(instance,'receiver.sqlite'));try{receiver.revoke(id);return{revoked:true}}finally{receiver.close()}}

export function configureApplication(instance,spec){directory(instance);demand(spec&&Object.keys(spec).sort().join()==='installationId,plan','Invalid application installation spec');const unlock=lock(instance,'activity',true);try{checkState(instance,verifyRelease(read(resolve(instance,'current.json')).current));const receiver=new HostReceiver(resolve(instance,'receiver.sqlite'));try{receiver.configureApplication(spec.installationId,spec.plan);return{configured:true}}finally{receiver.close()}}finally{unlock()}}
