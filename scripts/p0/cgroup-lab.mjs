import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { root } from '../lib/foundation.mjs';
export function cgroupLab(env) {
  const name='mily-p0-cg-'+randomBytes(12).toString('hex');
  const call=operation=>execFileSync('colima',['--profile','mily-os-p0','ssh','--','sudo','sh','-s','--',operation,name],
    {input:readFileSync(resolve(root,'scripts/p0/cgroup-lab.sh')),env,encoding:'utf8',timeout:15000});
  return {name,path:'/sys/fs/cgroup/'+name,create:()=>call('create'),remove:()=>call('remove')};
}
