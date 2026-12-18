// Generate a private, static preview from the real service path with synthetic
// credentials and a disposable registry. Never open the live platform database.
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes} from 'node:crypto';
import {IdentityStore} from '../p0/identity/store.mjs';
import {PlatformRegistry} from '../p0/platform/registry.mjs';
import {monitoringConsole} from '../p0/platform/console.mjs';
import {createProposal} from '../tools/monitoring-kit/exchange.mjs';
import {root} from './lib/foundation.mjs';

process.umask(0o077);
const temp=mkdtempSync(join(tmpdir(),'mily-console-'));
const store=new IdentityStore(join(temp,'identity.sqlite'));
const db=new PlatformRegistry(':memory:');
try {
  const scope={businessId:'vite-ai',environment:'test'},subject='preview';
  store.enroll({subjects:[subject],businesses:[{id:scope.businessId,environment:'test',name:'合成演示'}],
    grants:[{subject,...scope}]});
  const {token}=store.redeem(store.issue(subject,subject+':'+randomBytes(32).toString('base64')));
  const keys=db.enroll({...scope,installationId:'preview',ttlMs:180000,maxSeries:8,maxDailyPoints:2000,
    sources:[{resource:'approval-notice',alias:'approval_summary',template:'task.v1',minimumSeconds:60},
      {resource:'approval-notice',alias:'notification_windows',template:'ratio.v1',minimumSeconds:900}]});
  const proposal=createProposal('test','-',join(root,'docs/integration/examples/vite-ai.manifest.json'));
  const pending=db.propose(keys.publisher,proposal);
  const sample=JSON.parse(readFileSync(join(root,'docs/integration/wire/batch.json')));
  sample.plan_revision=db.decide(keys.reviewer,pending.manifest_sha256,'approve').plan_revision;
  const now=Date.now(),[task,ratio]=sample.events.map(e=>e.sample);
  task.observed_at=ratio.observed_at=ratio.window_end=now;
  task.last_heartbeat_at=now-15000;
  ratio.window_start=now-900000;
  db.accept(keys.collector,sample,now);
  const ui=monitoringConsole({identity:store,registry:db,bindings:[
    {...scope,subject,reader:keys.reader,installationId:'preview',resources:['approval-notice']}]});
  const dir=join(root,'.local/e033c');
  mkdirSync(dir,{recursive:true});
  const out=join(mkdtempSync(join(dir,'preview-')),'index.html');
  writeFileSync(out,ui.view(token,scope).replace('授权快照','合成演示 · 授权快照'),{mode:0o600,flag:'wx'});
  console.log(JSON.stringify({synthetic:true,output:out}));
} finally {db.close();store.close();rmSync(temp,{recursive:true,force:true});}
