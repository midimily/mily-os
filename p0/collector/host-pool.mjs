// Local Beta isolates each installation in one bounded v1 store. A request
// selects a store by the credential digest, never by fields supplied in a sample.
import {lstatSync,mkdirSync,mkdtempSync,readdirSync,realpathSync,renameSync,rmSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {demand} from '../identity/policy.mjs';
import {HostReceiver} from './receiver.mjs';
import * as archive from './rotation.mjs';

const digest=s=>createHash('sha256').update(s).digest('hex');
const validId=id=>typeof id==='string'&&/^[a-z][a-z0-9_-]{0,63}$/.test(id);
const matches=(row,scope)=>row.business===scope.businessId&&row.environment===scope.environment;
const limit=32;
function safe(path,directory=false){
  const stat=lstatSync(path);
  demand(realpathSync(path)===path&&stat.uid===process.getuid()&&!(stat.mode&0o077)&&
    (directory?stat.isDirectory():stat.isFile()&&stat.nlink===1),503,'unsafe_host_store');
}
function root(instance,create=false){
  const dir=join(instance,'hosts');
  if(!lstatSync(dir,{throwIfNoEntry:false})){
    if(!create)return;
    mkdirSync(dir,{mode:0o700});
  }
  safe(dir,true);
  return dir;
}
function files(instance) {
  const dir=root(instance);
  if(!dir)return [];
  const names=readdirSync(dir).filter(n=>n.endsWith('.sqlite')).sort();
  demand(names.length<=limit,503,'host_limit');
  return names.map(name=>join(dir,name));
}
function binding(file,verify=false) {
  safe(file);
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    db.exec('PRAGMA trusted_schema=OFF');
    const rows=db.prepare('SELECT id,business,environment,token_hash FROM installations LIMIT 2').all();
    const row=rows[0];
    demand(rows.length===1&&validId(row.id)&&file.endsWith('/'+row.id+'.sqlite')&&validId(row.business)&&
      ['test','staging'].includes(row.environment)&&/^[0-9a-f]{64}$/.test(row.token_hash)&&
      db.prepare('PRAGMA user_version').get().user_version===2,503,'invalid_host_binding');
    if(verify){
      demand(db.prepare('PRAGMA quick_check').get().quick_check==='ok',503,'invalid_host_store');
      archive.verifyArchive(db);
    }
    return row;
  }finally{db.close();}
}
export function verifyHostStores(instance){
  for(const file of files(instance))binding(file,true);
}

export function hostStatus(instance,scope){
  const hosts=[];
  for(const file of files(instance)){
    const row=binding(file);
    if(!matches(row,scope))continue;
    const db=new DatabaseSync(file,{readOnly:true});
    try{
      const status=db.prepare(`SELECT id,enabled,
        (SELECT max(received) FROM samples WHERE installation=i.id) lastStoredAt
        FROM installations i WHERE id=? AND business=? AND environment=?`)
        .get(row.id,scope.businessId,scope.environment);
      demand(status,503,'invalid_host_binding');
      hosts.push({id:row.id,enabled:status.enabled===1,lastStoredAt:status.lastStoredAt});
    }finally{db.close();}
  }
  return hosts;
}

export function provisionHost(instance,spec,persist){
  demand(validId(spec.id)&&validId(spec.businessId)&&['test','staging'].includes(spec.environment),400,'invalid_installation');
  const list=files(instance),file=join(root(instance,true),spec.id+'.sqlite');
  demand(!lstatSync(file,{throwIfNoEntry:false}),409,'installation_exists');
  demand(list.length<limit&&list.filter(f=>matches(binding(f),spec)).length<8,429,'host_limit');
  const stage=mkdtempSync(join(root(instance),'.incoming-')),temp=join(stage,'host.sqlite');
  let receiver;
  try{
    receiver=new HostReceiver(temp,undefined,archive);
    receiver.provision(spec,persist);
    receiver.close();
    receiver=null;
    renameSync(temp,file);
  }finally{
    receiver?.close();
    rmSync(stage,{recursive:true,force:true});
  }
}
export function withHost(instance,id,fn){
  demand(validId(id),400,'invalid_installation');
  const file=join(instance,'hosts',id+'.sqlite');
  binding(file);
  const receiver=new HostReceiver(file,undefined,archive);
  try{return fn(receiver);}finally{receiver.close();}
}
export function rotateHostKey(instance,id,persist){
  demand(validId(id),400,'invalid_installation');
  const file=join(instance,'hosts',id+'.sqlite');
  binding(file);
  const db=new DatabaseSync(file);
  try{
    db.exec('BEGIN IMMEDIATE');
    const token='mi_'+randomBytes(32).toString('base64url');
    demand(db.prepare('UPDATE installations SET token_hash=? WHERE id=? AND enabled=1').run(digest(token),id).changes===1,
      403,'installation_revoked');
    persist(token);
    db.exec('COMMIT');
    return {rotated:true,installationId:id};
  }finally{db.close();}
}

export function openHostPool(instance,onStored,intake){
  const entries=[],tokens=new Map();
  const empty=new HostReceiver(':memory:');
  const opened=new Set();
  let lastChange;
  function discover(){
    const change=lstatSync(join(instance,'hosts'),{throwIfNoEntry:false,bigint:true})?.mtimeNs;
    if(lastChange===change)return;
    for(const file of files(instance)){
      if(opened.has(file))continue;
      try{
        const row=binding(file);
        const receiver=new HostReceiver(file,onStored,archive);
        opened.add(file);
        entries.push({row,receiver});
        tokens.set(row.token_hash,{receiver,scope:{businessId:row.business,environment:row.environment}});
      }catch{
        process.emitWarning('无法校验主机安装，已隔离该安装。');
      }
    }
    lastChange=change;
  }
  discover();
  function writer(token){
    const key=typeof token==='string'&&digest(token);
    if(!tokens.has(key))discover();
    const store=tokens.get(key);
    demand(store,401,'installation_invalid');
    return store;
  }
  function write(token,sample,method){
    const {scope,receiver}=writer(token);
    const commit=()=>receiver[method](token,sample);
    return intake?intake.write(scope,'host',commit):commit();
  }
  return {
    authenticate(token){
      const {scope,receiver}=writer(token);
      const id=receiver.authenticate(token);
      demand(!intake?.read(scope).hostPaused,403,'operator_paused');
      return id;
    },
    accept:(token,sample)=>write(token,sample,'accept'),
    acceptApplication:(token,sample)=>write(token,sample,'acceptApplication'),
    list(scope){
      discover();
      return entries.filter(e=>matches(e.row,scope)).map(({row,receiver})=>({
        id:row.id,baseProfile:receiver.installationProfile(scope),enabled:receiver.activeId(scope)===row.id
      }));
    },
    select(scope,id){
      discover();
      const stores=entries.filter(e=>matches(e.row,scope)&&(!id||id===e.row.id));
      demand(!id||stores.length===1,404,'installation_not_found');
      demand(stores.length<=1,409,'installation_required');
      return stores[0]?.receiver??empty;
    },
    close(){empty.close();for(const entry of entries)entry.receiver.close();}
  };
}
