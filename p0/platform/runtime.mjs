import {join} from 'node:path';
import {lstatSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {resourceRoutes} from './edge.mjs';
import {openActivation} from './activation.mjs';
import {PlatformRegistry,schemaDigest} from './registry.mjs';

// V2 is opt-in. An absent, damaged or unapproved store cannot create a new
// registry, stop v1 or expose any project details to requesters.
export function openResources({identity,origin},publicKey,instance=process.cwd()) {
  const dir=join(instance,'resources');
  let registry;
  try {
    if(!lstatSync(dir,{throwIfNoEntry:false})) return null;
    const activation=openActivation(dir,publicKey);
    const source=new DatabaseSync(activation.database,{readOnly:true});
    try {
      source.exec('PRAGMA trusted_schema=OFF;PRAGMA busy_timeout=250');
      if(schemaDigest(source)!==PlatformRegistry.schemaDigest()||
        source.prepare('PRAGMA quick_check').get().quick_check!=='ok'||
        source.prepare('PRAGMA foreign_key_check').get())throw Error('invalid_registry');
    } finally {source.close();}
    registry=new PlatformRegistry(activation.database);
    registry.resourceScope(activation.bindings[0].reader,activation.approval);
    const routes=resourceRoutes({registry,identity,origin,activation,
      bindings:activation.bindings,scope:activation.scope});
    return {...routes,close:()=>registry.close()};
  } catch {
    registry?.close();
    process.emitWarning('资源指标授权或存储校验失败，已关闭扩展入口。',{code:'MILY_RESOURCES_DISABLED'});
    return null;
  }
}
