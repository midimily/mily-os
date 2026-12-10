import { cp, mkdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
await cp('/opt/workshop','/tmp/workshop',{recursive:true});
await mkdir('/tmp/workshop/state',{recursive:true});
const child=spawn(process.execPath,['check.mjs'],{cwd:'/tmp/workshop',env:process.env,stdio:'inherit'});
for(const signal of ['SIGTERM','SIGINT']) process.on(signal,()=>child.kill(signal));
child.on('exit',code=>{process.exitCode=code ?? 1;});
child.on('error',()=>{process.exitCode=1;});
