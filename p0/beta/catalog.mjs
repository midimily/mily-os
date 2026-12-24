// Local test installations only. Select a single receiver before touching the body.
// A directory name locates a signed binding, it never supplies its authority.
import {lstatSync,readdirSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {openInvitation,developerRoute} from './developer.mjs';
import {demand} from '../identity/policy.mjs';
import {digest} from '../platform/activation.mjs';
import {openTestInstallation} from '../platform/runtime.mjs';
import {management} from './management.mjs';
import {openIntake} from './intake.mjs';

export const productKey = id => typeof id==='string' && /^[a-z][a-z0-9_-]{0,63}$/.test(id);
export const productLimit=32;
export const environments=['test','staging'];
export function privateDirectory(path) {
  const stat=lstatSync(path);
  if(!stat.isDirectory() || realpathSync(path)!==path || stat.uid!==process.getuid() || stat.mode&0o077)
    throw Error('unsafe_test_directory');
}

export function openCatalog(options,publicKey,instance=process.cwd()) {
  const intake=options.intake??openIntake(instance);
  options={...options,intake};
  const keyOf=(id,environment)=>id+'/'+environment;
  const products=new Map(),collectors=new Map();
  function close() {
    for(const routes of products.values()) routes.close();
    products.clear();
    collectors.clear();
    intake.close();
  }
  const used=new Set();
  for(const environment of environments){
    const root=join(instance,environment+'-products');
    if(!lstatSync(root,{throwIfNoEntry:false}))continue;
    privateDirectory(root);
    const folders=readdirSync(root).filter(productKey);
    if(folders.length>productLimit)throw Error('test_product_limit');
    for(const id of folders) {
      const folder=join(root,id);
      let entry;
      try {
        privateDirectory(folder);
        if(lstatSync(join(folder,'resources/invite.json'),{throwIfNoEntry:false})){
          discover(id,environment);
          continue;
        }
        if(['withdrawn','prepared'].some(name=>lstatSync(join(folder,'resources',name+'.json'),{throwIfNoEntry:false})))continue;
        entry=openTestInstallation(options,publicKey,folder,environment);
        if(!entry)continue;
        const ids=[entry.collectorDigest,entry.readerDigest,entry.planRevision];
        if(entry.scope.businessId!==id || new Set(ids).size!==3 || ids.some(k=>used.has(k)))
          throw Error('test_binding_conflict');
        ids.forEach(k=>used.add(k));
        products.set(keyOf(id,environment),entry.routes);
        collectors.set(entry.collectorDigest,entry.routes);
      } catch {
        entry?.routes.close();
        process.emitWarning('测试安装与产品目录不匹配，已隔离该安装。');
      }
    }
  }
  // Discover new invitations only for an authorized scope.
  function discover(id,environment){
    if(!productKey(id)||!environments.includes(environment)||products.has(keyOf(id,environment))||products.size>=productLimit*2)return;
    const folder=join(instance,environment+'-products',id,'resources');
    let entry;
    try{
      if(!lstatSync(join(folder,'invite.json'),{throwIfNoEntry:false}))return;
      entry=openInvitation(options,publicKey,folder,id,environment);
      const ids=[entry.collectorDigest,entry.readerDigest,entry.planRevision];
      if(new Set(ids).size!==3||ids.some(k=>used.has(k)))throw Error('test_binding_conflict');
      ids.forEach(k=>used.add(k));
      products.set(keyOf(id,environment),entry.routes);
      collectors.set(entry.collectorDigest,entry.routes);
    }catch{entry?.routes.close();}
  }
  const lookup=scope=>products.get(keyOf(scope.businessId,scope.environment));
  const manage=management(options,instance,publicKey,(scope,subject,state)=>{
    discover(scope.businessId,scope.environment);
    return lookup(scope)?.review?.(subject,state);
  },(scope,decision)=>{
    discover(scope.businessId,scope.environment);
    const routes=lookup(scope);
    demand(routes?.renew,409,'invitation_unavailable');
    const before=routes.collectorDigest;
    const after=routes.renew({...decision,available:hash=>!used.has(hash)});
    if(before!==after){
      collectors.delete(before);
      collectors.set(after,routes);
      used.add(after);
    }
  });
  return {
    close,
    handle(req,res,next) {
      if(req.url.startsWith('/monitor/api/intake'))return manage(req,res);
      if(req.url==='/collector/v2/batches'||req.url==='/v2/plans/active') {
        const key=/^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization??'')?.[1];
        const routes=key&&collectors.get(digest(key));
        if(routes)return routes.handle(req,res,next);
        res.writeHead(401,{'Cache-Control':'no-store','Content-Type':'application/json',Connection:'close'});
        return res.end('{"error":"unauthorized"}');
      }
      const route=developerRoute.exec(req.url);
      if(route){
        const invite=products.get(keyOf(route[1],route[2]));
        if(invite?.developer)return invite.developer(req,res,route[3]);
      }
      const match=/^\/monitor\/api\/businesses\/([a-z][a-z0-9_-]{0,63})\/(test|staging)\/resources$/.exec(req.url);
      const routes=match&&products.get(keyOf(match[1],match[2]));
      return routes?routes.handle(req,res,next):next(req,res);
    },
    decorate(token,list) {
      for(const b of list)discover(b.id,b.environment);
      return list.map(b=>{
        const row=products.get(keyOf(b.id,b.environment))?.decorate(token,[b])[0]??b;
        const control=intake.read({businessId:b.id,environment:b.environment});
        return control.holds.length?{...row,intake:control}:row;
      });
    },
    diagnostics:(token,scope,now)=>lookup(scope)?.diagnostics(token,scope,now)??null,
    historyAccess:(token,scope,now)=>lookup(scope)?.historyAccess(token,scope,now)??null
  };
}
