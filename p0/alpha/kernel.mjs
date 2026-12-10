import {spawn} from 'node:child_process';
import {resolve} from 'node:path';
import {lock,read,config} from './release.mjs';
const instance=process.cwd(),release=process.argv[2],mode=process.argv[3];
const unlock=lock(instance,'activity',false),c=config(read('config.json'));
const child=spawn(c.workerd,['serve',resolve(instance,mode==='bootstrap'?'bootstrap.capnp':'workshop.capnp'),'--experimental','--socket-addr',`http=127.0.0.1:${c.kernelPort}`,'--control-fd=3'],{stdio:['ignore','ignore','pipe','pipe']});
// Secret bindings are absolute paths supplied by generated config via this fixed cwd.
let stopped=false,buffer='';
function stop(){if(stopped)return;stopped=true;child.kill('SIGTERM');setTimeout(()=>child.kill('SIGKILL'),2000).unref()}
process.on('disconnect',stop);process.on('SIGTERM',stop);process.on('SIGINT',stop);
child.stderr.on('data',()=>{}); // Workerd diagnostics stay out of credential-bearing public output.
child.stdio[3].on('data',b=>{buffer+=b; if(buffer.length>4096){stop();return}while(buffer.includes('\n')){const n=buffer.indexOf('\n'),line=buffer.slice(0,n);buffer=buffer.slice(n+1);try{const r=JSON.parse(line);if(r.event==='listen'&&process.connected)process.send({event:'listen',pid:child.pid,port:r.port})}catch{stop()}}});
child.on('error',()=>{unlock();process.exit(1)});
child.on('exit',code=>{unlock();process.exitCode=stopped?0:(code??1);if(process.connected)process.disconnect()});
