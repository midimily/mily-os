// Exercise both command boundaries as a non-root operator under a throwaway root.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {root,readJson} from '../../lib/foundation.mjs';
import {pilotScope} from '../../../p0/platform/production.mjs';
import {PlatformRegistry} from '../../../p0/platform/registry.mjs';
import {createProposal} from '../../../tools/monitoring-kit/exchange.mjs';
import {installTest} from '../e039/test-install.mjs';
import {sample} from '../e039/fixture.mjs';
import {manifest} from '../e039/v17.mjs';

assert(process.getuid()!==0&&process.argv.length===2);
process.umask(0o077);
const dir=mkdtempSync(join(realpathSync(tmpdir()),'e045-cli-'));
try {
  const {build}=createRequire(join(readJson('.local/p0/alpha-build.json').checkout,
    'packages/workshop-backend/package.json'))('esbuild');
  const instance=join(dir,'instance'),local=join(dir,'.local/e045-owner'),kit=join(dir,'artifacts/e045-platform');
  for(const p of [instance,local,kit])mkdirSync(p,{recursive:true});
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  writeFileSync(join(local,'owner.pem'),privateKey.export({type:'pkcs8',format:'pem'}),{flag:'wx'});
  const test=installTest(instance);
  const testDB=new PlatformRegistry(join(instance,'resources/platform.sqlite'));
  let activeTest;
  try{activeTest=testDB.collectorPlan(test.testToken,{businessId:'vite-ai',environment:'test',installationId:'vite-ai-test-e034'});}
  finally{testDB.close();}
  const switched=test.change(activeTest,manifest);
  assert.equal(switched.testRevision,'1.2.0');
  const baseline=()=>readFileSync(join(instance,'resources/activation.json'));
  const saved=baseline();
  const proposal=createProposal('production','-',join(root,'docs/integration/e039/manifest.json'));
  const define={MILY_OPERATOR_PUBLIC_KEY:JSON.stringify(test.testKey),
    MILY_PRODUCTION_PUBLIC_KEY:JSON.stringify(publicKey.export({type:'spki',format:'pem'})),
    MILY_PRODUCTION_PROPOSAL:JSON.stringify(proposal)};
  for(const [entry,file] of [['scripts/release/e045/owner.mjs','owner'],['scripts/release/e045/owner.mjs','window'],['deploy/e045/control.mjs','pilot']]){
    await build({absWorkingDir:root,entryPoints:[entry],bundle:true,format:'esm',platform:'node',
      target:'node22',outfile:join(kit,file+'.mjs'),define:{...define,MILY_RENEW_ONLY:String(file==='owner'),MILY_FIRST_WINDOW:String(file==='window')}});
  }
  function call(file,args,input,fail=false){
    const res=spawnSync(process.execPath,[join(kit,file+'.mjs'),...args],{cwd:dir,env:{PATH:process.env.PATH},
      input:input??'',timeout:10000,maxBuffer:65536});
    assert.equal(res.status,fail?1:0,'unexpected '+args[0]+' status');
    if(fail){assert.equal(res.stdout.length,0);return;}
    return res.stdout;
  }
  const pilot=(op,bytes,destination,fail=false)=>JSON.parse(call('pilot',[op,instance,...(destination?[destination]:[])],bytes,fail)??'null');
  const folder=join(instance,'resources-production');
  assert.equal(pilot('production-status').production,'absent');
  pilot('validate-authorize-production',saved,null,true);
  let prev,previousToken,point;
  for(const op of ['authorize-production','rotate-production']){
    const id=randomBytes(16).toString('hex');
    const tool=prev?'owner':'window';
    if(!prev)call('owner',[op,id],null,true);
    if(prev)call('window',[op,id,prev],null,true);
    const payload=call(tool,[op,id,...(prev?[prev]:[])]);
    const token=readFileSync(join(local,id,'collector-token'),'utf8');
    assert(!payload.includes(token));
    const grant=JSON.parse(readFileSync(join(local,id,'grant.json')));
    assert.equal(grant.approval.expiresAt-grant.approval.issuedAt,prev?30*86400000:1800000);
    assert.deepEqual(Object.keys(grant).sort(),['approval','signature']);
    assert.equal(pilot('validate-'+op,payload).ok,true);
    const stage=join(dir,'stage');
    const result=pilot(op,payload,stage);
    if(prev)renameSync(folder,join(dir,'old'));
    renameSync(stage,folder);
    assert.equal(result.production,'configured');
    const db=new PlatformRegistry(join(folder,'platform.sqlite'));
    try{
      const plan=db.collectorPlan(token,pilotScope,grant.approval);
      const receipt=JSON.parse(call(tool,['confirm',id],JSON.stringify(plan)));
      if(prev)call('window',['confirm',id],JSON.stringify(plan),true);
      assert.equal(receipt.authenticatedPlan,true);
      assert.equal(receipt.reported,false);
      call('owner',['confirm',id],JSON.stringify({...plan,environment:'test'}),true);
      point??=sample(plan.plan_revision);
      if(prev)assert.throws(()=>db.collectorPlan(previousToken,pilotScope));
      assert.equal(db.accept(token,point,Date.now(),grant.approval).status,prev?'duplicate':'stored');
    }finally{db.close();}
    assert.equal(pilot('production-status').remaining,319);
    previousToken=token;
    prev=id;
  }
  assert.equal(pilot('revoke-production',null,join(dir,'withdrawn')).production,'revoked');
  assert.deepEqual(baseline(),saved);
  console.log(JSON.stringify({lab:true,test:'1.2.0',temporaryIssuer:true,confirmed:2,retained:1,
    firstWindowMinutes:30,windowRotationRefused:true,oldTokenRefused:true,revokeVerified:true,productionContacted:false}));
}finally{rmSync(dir,{recursive:true,force:true});}
