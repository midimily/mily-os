import {existsSync,statSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {relative,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {files} from '../../p0/alpha/release.mjs';
import {operate} from '../../p0/beta/operator.mjs';
import {productLimit} from '../../p0/beta/catalog.mjs';
import {root,readJson} from '../lib/foundation.mjs';

const MiB=1024**2;
// Model the current receiver, registry and shared trend limits at 4 KiB per page.
// Identity, kernel state, logs etc. have no such bound. Do not infer admission.
const pageBytes=4096,receiverPages=16384,registryPages=16384,trendPages=6144;
export function capacity(targetGiB,inventory=null){
  const targetMiB=targetGiB==null?null:targetGiB*1024;
  if(targetMiB!==null&&(!Number.isFinite(targetGiB)||targetGiB<=0||!Number.isSafeInteger(targetMiB*MiB)))
    throw Error('invalid_target_disk_gib');
  const model=(hosts,plans,extraBytes=0)=>{
    const mainMiB=(hosts*receiverPages+plans*registryPages+trendPages)*pageBytes/MiB;
    const oneCopyMiB=mainMiB+Math.ceil(extraBytes/MiB);
    const copies=n=>{
      const neededMiB=oneCopyMiB*n;
      return {neededMiB,remainingMiB:targetMiB===null?null:targetMiB-neededMiB};
    };
    return {hosts,plans,mainMiB,live:copies(1),withSnapshot:copies(2),duringRestore:copies(3)};
  };
  return {system:'mily-os',targetMiB,pageBytes,capacityValidated:false,
    single:model(1,1),pair:model(2,2),registrationLimits:model(32,productLimit),
    measured:inventory&&{...inventory,projection:model(inventory.hosts,inventory.plans,inventory.otherBytes)}};
}

// Called under the offline activity lock. Never export file paths or scope names.
export function measure(instance){
  const stats={hosts:0,plans:0,totalBytes:0,otherBytes:0};
  for(const path of files(instance)){
    const name=relative(instance,path),size=statSync(path).size;
    stats.totalBytes+=size;
    if(/^hosts\/[^/]+\.sqlite$/.test(name))stats.hosts++;
    else if(/^(test|staging)-products\/[^/]+\/resources\/platform\.sqlite$/.test(name))stats.plans++;
    else if(name!=='trends.sqlite'){stats.otherBytes+=size;continue;}
    const db=new DatabaseSync(path,{readOnly:true});
    try{
      if(db.prepare('PRAGMA page_size').get().page_size!==pageBytes)throw Error('unsupported_page_size');
      const pages=name==='trends.sqlite'?trendPages:name.startsWith('hosts/')?receiverPages:registryPages;
      if(size===0||size>pages*pageBytes)throw Error('unexpected_database_size');
    }finally{db.close();}
  }
  return stats;
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  try{
    const args=process.argv.slice(2);
    if(args.length>1||args[0]==='')throw Error('invalid_arguments');
    const source=resolve(root,'.local/inputs.json');
    const target=existsSync(source)?readJson(source).inputs.find(i=>i.id==='target_disk_gib')?.value:null;
    const instance=args.length?resolve(args[0]):null;
    const inventory=instance?operate(instance,()=>measure(instance),{inspect:true,requireIntake:true}):null;
    console.log(JSON.stringify(capacity(target,inventory)));
  }catch(error){
    const known=['invalid_target_disk_gib','unsupported_page_size','unexpected_database_size','Instance busy','invalid_arguments'];
    console.error(JSON.stringify({system:'mily-os',error:known.includes(error.message)?error.message:'capacity_unavailable'}));
    process.exitCode=1;
  }
}
