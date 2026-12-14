import {spawnSync} from 'node:child_process';
import {constants} from 'node:os';

const quote=value=>"'"+String(value).replaceAll("'","'\\''")+"'";

/** Run stages in order, replacing this scheduler on supported POSIX runtimes. */
export function runNodeStages(stages,{cwd,node=process.execPath,stdio='inherit',announce=true}={}){
 if(stdio==='inherit'&&process.platform!=='win32'&&typeof process.execve==='function'){
  // The shell retains no Node heap while TypeScript or a test child is running.
  // Every argument is literal; stage names, paths and source text cannot become shell code.
  const commands=['set -e'];
  for(const [index,{name,args}] of stages.entries()){
   if(announce)commands.push("printf '%s\\n' "+quote('CHECK: '+name));
   commands.push((index===stages.length-1?'exec ':'')+[node,...args].map(quote).join(' '));
  }
  if(cwd)process.chdir(cwd);
  process.execve('/bin/sh',['sh','-c',commands.join('\n')],process.env);
  throw Error('Process replacement unexpectedly returned');
 }
 // Keep the same checks available on platforms without POSIX process replacement.
 for(const {name,args} of stages){
  if(announce)console.log('CHECK: '+name);
  const result=spawnSync(node,args,{cwd,stdio});
  if(result.error){
   if(announce)console.error('CHECK failed to start '+name+': '+result.error.message);
   return 1;
  }
  if(result.signal){
   if(announce)console.error('CHECK terminated during '+name+': '+result.signal);
   return 128+(constants.signals[result.signal]??1);
  }
  if(result.status!==0)return result.status??1;
 }
 return 0;
}
