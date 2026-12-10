import { readdir,lstat,rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { validJobId } from './journal.mjs';
/** Validate the complete dedicated namespace before deleting anything; never follow symlinks. */
export async function recoverExecutions(journal,cgroups,directory) {
  const rows=journal.rows(),known=new Set(rows.map(row=>row.id)),disk=[];
  for(const entry of await readdir(directory,{withFileTypes:true})){
    const id=entry.name.slice(4);
    if(!entry.name.startsWith('job-')||!validJobId(id)||!known.has(id)||!entry.isDirectory())throw new Error('UNOWNED_EXECUTION_STATE');
    for(const file of await readdir(resolve(directory,entry.name))){
      const stat=await lstat(resolve(directory,entry.name,file));
      if(file!=='child.capnp'||!stat.isFile()||stat.isSymbolicLink())throw new Error('UNOWNED_EXECUTION_STATE');
    }
    disk.push(id);
  }
  for(const id of await cgroups.ids())if(!known.has(id))throw new Error('UNOWNED_EXECUTION_STATE');
  const recovered=[];
  for(const row of rows){
    const stats=await cgroups.stats(row.id);
    await cgroups.remove(row.id);
    if(disk.includes(row.id))await rm(resolve(directory,'job-'+row.id),{recursive:true});
    if(row.status==='running'){
      const metrics={...stats,recovered:true};journal.finish(row.id,'INTERRUPTED',metrics);
      recovered.push({id:row.id,reason:'INTERRUPTED',...metrics});
    }
  }
  journal.prune();return recovered;
}
