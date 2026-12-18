// Run separately from VPS B. Status never sends a request. Public mode is manual opt-in.
import {mkdirSync,realpathSync,lstatSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {readPrivate} from '../p0/platform/private-file.mjs';
import {relay} from '../p0/platform/notifications.mjs';
import {root} from './lib/foundation.mjs';
import {Observer,INTERVAL,probeEntry} from '../p0/platform/observer.mjs';

const command=process.argv[2]??'status';
if(process.argv.length>3||!['status','watch-public','once-public','resident','resident-status'].includes(command))
  throw Error('Usage: pnpm platform:observer [status|watch-public|once-public|resident|resident-status]');
process.umask(0o077);
const resident=command.startsWith('resident');
const send=command==='resident'?relay(readPrivate('/run/credentials/mily-observer.service/channels')):null;
const dir=resident?'/var/lib/mily-observer':resolve(root,'.local/e033b/observer');
mkdirSync(dir,{mode:0o700,recursive:true});
const file=resolve(dir,'entry.sqlite');
if(realpathSync(dir)!==dir || lstatSync(dir).mode&0o077 ||
  (existsSync(file) && (!lstatSync(file).isFile() || lstatSync(file).nlink!==1))) throw Error('unsafe_observer_directory');
const observer=new Observer(file,'entry',{notifications:resident});
const stop=new AbortController();
for(const name of ['SIGINT','SIGTERM']) process.on(name,()=>stop.abort());
try {
  if(command==='status'||command==='resident-status') console.log(JSON.stringify({...observer.status(),events:observer.history()}));
  else do {
    const start=performance.now(),last=observer.status().lastAt;
    if(last!==null && Date.now()-last<INTERVAL/2) {
      if(command==='once-public') throw Error('too_soon');
    } else console.log(JSON.stringify(observer.record(await probeEntry())));
    if(send) {
      const delivery=await observer.flush(send);
      if(delivery) console.log(JSON.stringify({delivery}));
    }
    if(command==='once-public'||stop.signal.aborted) break;
    try {await wait(Math.max(1,INTERVAL-(performance.now()-start)),null,{signal:stop.signal});}
    catch(e){if(e.name!=='AbortError')throw e;}
  } while(!stop.signal.aborted);
} finally {observer.close();}
