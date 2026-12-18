// Prepare a single synthetic test grant in a private, temporary staging directory.
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {authority} from './fixture.mjs';
import {buildApp,buildRecoveryTool} from './build.mjs';
import {PlatformRegistry} from '../../../p0/platform/registry.mjs';
import {createProposal} from '../../../tools/monitoring-kit/exchange.mjs';
import {root} from '../../lib/foundation.mjs';

process.umask(0o077);
const dir=process.argv[2],signer=authority();
const app=await buildApp(join(dir,'app'),signer.pem);
await buildRecoveryTool(join(dir,'quarantine.mjs'));
const resources=join(dir,'resources');
mkdirSync(resources);
const db=new PlatformRegistry(join(resources,'platform.sqlite'));
try {
  const scope={businessId:'vite-ai',environment:'test',installationId:'trial'};
  const keys=db.enroll({...scope,ttlMs:180000,maxSeries:8,maxDailyPoints:2000,sources:[
    {resource:'approval-notice',alias:'approval_summary',template:'task.v1',minimumSeconds:60},
    {resource:'approval-notice',alias:'notification_windows',template:'ratio.v1',minimumSeconds:900}]});
  const change=db.propose(keys.publisher,createProposal('test','-',join(root,'docs/integration/examples/vite-ai.manifest.json')));
  const plan=db.decide(keys.reviewer,change.manifest_sha256,'approve');
  const activation=signer.issue({scope,keys,subject:'operator',resources:['approval-notice'],plan});
  writeFileSync(join(resources,'activation.json'),JSON.stringify(activation),{flag:'wx'});
  writeFileSync(join(dir,'test-collector'),keys.collector,{flag:'wx'});
  console.log(JSON.stringify({buildId:app.buildId,scope:'test',fixture:true}));
} finally {db.close();}
