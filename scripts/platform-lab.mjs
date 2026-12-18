// Per-run, synthetic test identity. There is no option to select a remote host or production DB.
import {mkdtempSync, mkdirSync, writeFileSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {root} from './lib/foundation.mjs';
import {PlatformRegistry} from '../p0/platform/registry.mjs';
import {openLab} from '../p0/platform/http.mjs';

if (process.argv.length!==2) throw Error('Usage: pnpm platform:lab');
process.umask(0o077);
const parent=join(root,'.local','e033');
mkdirSync(parent,{recursive:true});
const dir=mkdtempSync(join(parent,'lab-'));
const registry=new PlatformRegistry(join(dir,'platform.sqlite'));
const keys=registry.enroll({
  businessId:'vite-ai',environment:'test',installationId:'local-test',ttlMs:180000,
  maxSeries:8,maxDailyPoints:2000,
  sources:[
    {resource:'approval-notice',template:'task.v1',alias:'approval_summary',minimumSeconds:60,requiredId:'approval_delivery'},
    {resource:'approval-notice',template:'ratio.v1',alias:'notification_windows',minimumSeconds:900}
  ]
});
const lab=await openLab(registry);
const files=[];
// Install signal handlers before any credentials are written. pnpm and the terminal
// may both forward the same interrupt. Remove local tokens before asynchronous shutdown.
const stopped=new Promise(resolve=>{
  for (const sig of ['SIGINT','SIGTERM','SIGHUP']) process.on(sig,resolve);
});
try {
  for (const [role,token] of Object.entries(keys)) {
    const path=join(dir,role+'.curl');
    writeFileSync(path,'header = "Authorization: Bearer '+token+'"\n',{mode:0o600,flag:'wx'});
    files.push(path);
  }
  console.log(JSON.stringify({environment:'test',origin:lab.origin,directory:dir,production:false}));
  await stopped;
} finally {
  try {
    for (const file of files) {
      try { unlinkSync(file); } catch (e) { if (e.code!=='ENOENT') throw e; }
    }
  } finally {
    try { await lab.close(); } finally { registry.close(); }
  }
}
