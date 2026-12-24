import {join} from 'node:path';
import {lstatSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {resourceRoutes} from './edge.mjs';
import {digest,openActivation} from './activation.mjs';
import {checkPilotStore,checkBotStore} from './production.mjs';
import {createPublicKey} from 'node:crypto';
import {PlatformRegistry,schemaDigest} from './registry.mjs';

// V2 is opt-in. An absent, damaged or unapproved store cannot create a new
// registry, stop v1 or expose any project details to requesters.
function openOne({identity,origin,history,intake},publicKey,instance,environment,bot=false) {
  const production=environment==='production';
  const dir=join(instance,bot?'resources-bot':production?'resources-production':'resources');
  let registry;
  try {
    if(!lstatSync(dir,{throwIfNoEntry:false})) return null;
    const activation=openActivation(dir,publicKey,Date.now,environment,bot);
    const source=new DatabaseSync(activation.database,{readOnly:true});
    try {
      source.exec('PRAGMA trusted_schema=OFF;PRAGMA busy_timeout=250');
      if(schemaDigest(source)!==PlatformRegistry.schemaDigest()||
        source.prepare('PRAGMA quick_check').get().quick_check!=='ok'||
        source.prepare('PRAGMA foreign_key_check').get())throw Error('invalid_registry');
      if(production)(bot?checkBotStore:checkPilotStore)(source,activation.approval);
    } finally {source.close();}
    registry=new PlatformRegistry(activation.database);
    registry.resourceScope(activation.bindings[0].reader,activation.approval);
    const routes=resourceRoutes({registry,identity,origin,activation,history,bot,intake:production?undefined:intake,
      bindings:activation.bindings,scope:activation.scope});
    const {collectorDigest,readerDigest,planRevision}=activation.approval;
    return {routes:{...routes,close:()=>registry.close()},scope:activation.scope,collectorDigest,readerDigest,planRevision};
  } catch {
    registry?.close();
    process.emitWarning('资源指标授权或存储校验失败，已关闭扩展入口。',{code:'MILY_RESOURCES_DISABLED'});
    return null;
  }
}

// Released test-only builds have no production issuer. Neither configuration
// on disk nor an HTTP parameter can select an issuer or turn this into a pilot.
export function openResources(options,publicKey,instance=process.cwd()) {
  return openTestInstallation(options,publicKey,instance)?.routes??null;
}

export function openTestInstallation(options,publicKey,instance,environment='test') {
  if(!['test','staging'].includes(environment))throw Error('test_environment_required');
  return openOne(options,publicKey,instance,environment);
}

export function openDualResources(options,testKey,productionKey,instance=process.cwd()) {
  const test=openOne(options,testKey,instance,'test');
  let prod;
  try {
    if(createPublicKey(testKey).equals(createPublicKey(productionKey)))throw Error('shared_issuer');
    prod=openOne(options,productionKey,instance,'production');
    if(!prod)return test?.routes??null;
    if(test&&new Set([test.collectorDigest,test.readerDigest,test.planRevision,
      prod.collectorDigest,prod.readerDigest,prod.planRevision]).size!==6)throw Error('shared_identity');
  } catch {
    prod?.routes.close();
    process.emitWarning('生产指标授权冲突，已关闭生产扩展。',{code:'MILY_PILOT_DISABLED'});
    return test?.routes??null;
  }
  const extra=openOne({...options,history:undefined},productionKey,instance,'production',true);
  let robot;
  if(extra){
    const stores=[extra,prod,test].filter(Boolean);
    const ids=stores.flatMap(s=>[s.collectorDigest,s.readerDigest,s.planRevision]);
    if(new Set(ids).size===ids.length)robot=extra;
    else extra.routes.close();
  }
  // Only the independent bearer can select this receiver. No dashboard or
  // history URL is forwarded. The operator sees the projection in diagnostics.
  function withRobot(base){
    if(!robot)return base;
    return {...base,botEvidence(now){
      try{return robot.routes.queueEvidence(now);}catch{return null;}
    },handle(req,res,next){
      if(req.url==='/v2/plans/active'||req.url==='/collector/v2/batches'){
        const key=/^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization??'')?.[1];
        if(key&&digest(key)===robot.collectorDigest)return robot.routes.handle(req,res,next);
      }
      return base.handle(req,res,next);
    },close(){try{robot.routes.close();}finally{base.close();}}};
  }
  if(!test)return withRobot(prod.routes);
  const a=test.routes,b=prod.routes;
  // Choose exactly one verifier before consuming the body. Never retry a
  // rejected batch on another installation. Recheck authorization at commit.
  function handle(req,res,next) {
    if(req.url==='/v2/plans/active'||req.url==='/collector/v2/batches') {
      const token=/^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization??'')?.[1];
      return (token&&digest(token)===prod.collectorDigest?b:a).handle(req,res,next);
    }
    return a.handle(req,res,(request,response)=>b.handle(request,response,next));
  }
  const route=scope=>scope.environment==='production'?b:a;
  return withRobot({handle,queueEvidence:b.queueEvidence,decorate:(token,list)=>b.decorate(token,a.decorate(token,list)),
    diagnostics:(token,scope,now)=>route(scope).diagnostics(token,scope,now),
    historyAccess:(token,scope,now)=>route(scope).historyAccess(token,scope,now),
    close(){try{a.close();}finally{b.close();}}});
}
