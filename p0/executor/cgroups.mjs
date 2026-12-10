import { statfs,readdir,mkdir,writeFile,readFile,rmdir,lstat } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { validJobId } from './journal.mjs';
import { POLICY } from './protocol.mjs';
export const CGROUP_ROOT='/run/mily-cgroup';
const number=value=>{if(!/^\d+$/.test(value.trim())||!Number.isSafeInteger(Number(value)))throw new Error('INVALID_CGROUP_VALUE');return Number(value)};
export function parseEvents(text) {
  const values={};for(const line of text.trim().split('\n')){const [key,value,...extra]=line.trim().split(/\s+/);if(!key||extra.length||value===undefined||Object.hasOwn(values,key))throw new Error('INVALID_CGROUP_VALUE');values[key]=number(value)}
  return values;
}
export class TaskCgroups {
  path(id){if(!validJobId(id))throw new Error('INVALID_JOB');return resolve(CGROUP_ROOT,'job-'+id)}
  async verifyRoot(){
    if((await statfs(CGROUP_ROOT)).type!==0x63677270)throw new Error('CGROUP_V2_REQUIRED');
    for(const [name,value] of Object.entries({'memory.max':String(POLICY.totalMemoryBytes),'memory.swap.max':'0','pids.max':'64','cpu.max':'100000 100000'}))
      if((await readFile(resolve(CGROUP_ROOT,name),'utf8')).trim()!==value)throw new Error('CGROUP_PARENT_LIMIT_MISMATCH');
    number(await readFile(resolve(CGROUP_ROOT,'memory.peak'),'utf8'));
    const events=parseEvents(await readFile(resolve(CGROUP_ROOT,'memory.events.local'),'utf8'));
    if(!Number.isSafeInteger(events.oom_kill))throw new Error('INVALID_CGROUP_VALUE');
  }
  async ids(){
    const ids=[];for(const entry of await readdir(CGROUP_ROOT,{withFileTypes:true}))if(entry.isDirectory()){
      if(!entry.name.startsWith('job-')||!validJobId(entry.name.slice(4)))throw new Error('UNKNOWN_CGROUP');ids.push(entry.name.slice(4));
    }return ids;
  }
  async exists(id){try{const st=await lstat(this.path(id));if(!st.isDirectory()||st.isSymbolicLink())throw new Error('INVALID_CGROUP');return true}catch(error){if(error.code==='ENOENT')return false;throw error}}
  async create(id){
    const path=this.path(id);await mkdir(path);
    for(const [name,value] of Object.entries({'memory.max':String(POLICY.hardMemoryBytes),'memory.swap.max':'0','memory.oom.group':'1','pids.max':'32'})){
      await writeFile(resolve(path,name),value);if((await readFile(resolve(path,name),'utf8')).trim()!==value)throw new Error('CGROUP_LIMIT_MISMATCH');
    }
  }
  kill(id){try{writeFileSync(resolve(this.path(id),'cgroup.kill'),'1')}catch(error){if(error.code!=='ENOENT')throw error}}
  async stats(id){
    if(!await this.exists(id))return null;
    const path=this.path(id),[peak,events,limit,swap]=await Promise.all(['memory.peak','memory.events.local','memory.max','memory.swap.max'].map(name=>readFile(resolve(path,name),'utf8')));
    const parsed=parseEvents(events);if(!Number.isSafeInteger(parsed.oom_kill))throw new Error('INVALID_CGROUP_VALUE');
    return {memoryPeakBytes:number(peak),memoryMaxBytes:number(limit),swapMaxBytes:number(swap),memoryEvents:parsed};
  }
  async remove(id){
    if(!await this.exists(id))return;
    this.kill(id);const path=this.path(id);
    for(let i=0;i<100;i++){
      const events=parseEvents(await readFile(resolve(path,'cgroup.events'),'utf8'));
      if(events.populated===0){await rmdir(path);return}
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    throw new Error('CGROUP_STILL_POPULATED');
  }
}
