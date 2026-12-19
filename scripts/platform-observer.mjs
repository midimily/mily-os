// Run separately from VPS B. Status never sends a request. Public mode is manual opt-in.
import {mkdirSync,realpathSync,lstatSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {readPrivate} from '../p0/platform/private-file.mjs';
import {relay} from '../p0/platform/notifications.mjs';
import {root} from './lib/foundation.mjs';
import {Observer,INTERVAL,probeEntry,readIncidentTimeline,observerHealth} from '../p0/platform/observer.mjs';

const command=process.argv[2]??'status';
if(process.argv.length>3||!['status','watch-public','once-public','resident','resident-status','timeline','resident-timeline','resident-watch','resident-health'].includes(command))
  throw Error('Usage: pnpm platform:observer [status|watch-public|once-public|resident|resident-status|timeline|resident-timeline|resident-watch|resident-health]');
process.umask(0o077);
const resident=command.startsWith('resident');
const send=command==='resident'?relay(readPrivate('/run/credentials/mily-observer.service/channels')):null;
const dir=resident?'/var/lib/mily-observer':resolve(root,'.local/e033b/observer');
const health=command==='resident-health';
const timeline=health||command.endsWith('timeline');
if(!timeline) mkdirSync(dir,{mode:0o700,recursive:true});
const file=resolve(dir,'entry.sqlite');
if(realpathSync(dir)!==dir || lstatSync(dir).mode&0o077 ||
  (existsSync(file) && (!lstatSync(file).isFile() || lstatSync(file).nlink!==1))) throw Error('unsafe_observer_directory');
if(timeline) {
  const entry=lstatSync(file);
  if(entry.uid!==process.getuid() || entry.mode&0o077) throw Error('unsafe_observer_database');
  const snapshot=readIncidentTimeline(file,'entry');
  const report=health?observerHealth(snapshot):snapshot;
  console.log(JSON.stringify(report));
  if(health&&report.issues.length) process.exitCode=2;
} else await run();

async function run() {
  const observer=new Observer(file,'entry',{notifications:!!send||command==='resident-status'});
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
}
