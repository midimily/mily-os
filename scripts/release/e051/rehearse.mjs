// Two disposable HTTPS services on loopback only. Synthetic credentials, no production DB or network.
import assert from 'node:assert/strict';
import {cpSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {execFileSync,spawn} from 'node:child_process';
import {request} from 'node:https';
import {createRequire} from 'node:module';
import {randomBytes,generateKeyPairSync} from 'node:crypto';
import {once} from 'node:events';
import {root,readJson} from '../../lib/foundation.mjs';
import {hash} from '../../../p0/alpha/release.mjs';
process.umask(0o077);
const node=realpathSync(join(root,'.local/p0/toolchain/node_modules/node/bin/node'));
const workerd=realpathSync(join(root,'.local/p0/toolchain/node_modules/workerd/bin/workerd'));
const dir=mkdtempSync(join(root,'.local/p0/e051-')),app=join(dir,'shared');
const domain='mily.midimily.com',origin='https://'+domain+':8447';
const servers=[];
const save=(name,value)=>writeFileSync(name,JSON.stringify(value),{mode:0o600});
const run=(...args)=>execFileSync(node,args,{encoding:'utf8',cwd:root,timeout:60000});
const credential=username=>({username,passwordHash:randomBytes(32).toString('hex')});
const manager=credential('manager'),legacy=credential('legacy');
const publicKey=()=>generateKeyPairSync('ed25519').publicKey.export({format:'pem',type:'spki'});
const key=name=>join(dir,name+'.key'),cert=name=>join(dir,name+'.pem');
async function start(name,release,hostname,port,kernelPort,accounts,businesses=[],grants=[]){
  const instance=join(dir,name+'-state'),cli=join(release,'cli.mjs');
  const config=join(dir,name+'-config.json'),users=join(dir,name+'-users.json');
  save(config,{node,workerd,listenHost:'127.0.0.1',origin:'https://'+hostname+':'+port,port,kernelPort});
  save(users,{accounts,businesses,grants});
  run(cli,'init',release,instance,config,users,key(name),cert(name));
  const child=spawn(node,[cli,'serve',instance],{cwd:dir,stdio:['ignore','pipe','inherit','ipc']});
  servers.push(child);
  const watchdog=setTimeout(()=>child.kill(),20000);
  try{
    const [msg]=await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw Error('service_failed')})]);
    assert.equal(JSON.parse(msg).identityAvailable,true);
  }finally{clearTimeout(watchdog);}
}
function api(path,expected,{cookie,body,ref}={}){
  return new Promise((resolve,reject)=>{
    const bytes=body===undefined?null:Buffer.from(JSON.stringify(body));
    const req=request({hostname:'127.0.0.1',port:8447,servername:domain,ca:readFileSync(cert('portal')),agent:false,
      path:'/monitor/api/'+path,method:bytes||path==='logout'?'POST':'GET',
      headers:{host:domain+':8447',origin,'sec-fetch-site':'same-origin','x-mily-request':'monitor',...(ref?{'x-mily-session-ref':ref}:{}),
        ...(cookie?{cookie}:{}),...(bytes?{'content-type':'application/json','content-length':String(bytes.length)}:{})}},
      res=>{
        const parts=[];
        res.on('data',p=>parts.push(p));
        res.on('end',()=>{
          try{
            assert.equal(res.statusCode,expected,path+' HTTP '+res.statusCode);
            const data=Buffer.concat(parts);
            resolve({data:path==='agent.zip'?data:JSON.parse(data),cookie:res.headers['set-cookie']?.[0].split(';')[0]});
          }catch(e){reject(e);}
        });
      });
    req.on('error',reject);req.end(bytes);
  });
}
try{
  for(const [name,host] of [['portal',domain],['invite','localhost']]){
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-keyout',key(name),'-out',cert(name),
      '-subj','/CN='+host,'-addext','subjectAltName=DNS:'+host,'-addext','basicConstraints=critical,CA:FALSE'],{stdio:'pipe'});
  }
  writeFileSync(join(dir,'verify.pem'),publicKey());
  const beta=JSON.parse(run('scripts/p0/alpha-build.mjs','--beta-invite',join(dir,'verify.pem'))).directory;
  cpSync(resolve(process.argv[2]??'artifacts/e051-platform/E051/app'),app,{recursive:true});
  const backend=createRequire(join(readJson('.local/p0/alpha-build.json').checkout,'packages/workshop-backend/package.json'));
  backend('esbuild').buildSync({entryPoints:['p0/platform/server.mjs'],platform:'node',bundle:true,target:'node24',format:'esm',
    outfile:join(app,'server.mjs'),alias:{jose:backend.resolve('jose')},define:{MILY_INVITATION_CA:JSON.stringify(readFileSync(cert('invite'),'utf8')),
      MILY_PRODUCTION_PUBLIC_KEY:JSON.stringify(publicKey()),MILY_OPERATOR_PUBLIC_KEY:JSON.stringify(publicKey())}});
  const meta=readJson(join(app,'release.json'));
  meta.files['server.mjs']=hash(join(app,'server.mjs'));
  save(join(app,'release.json'),meta);
  await start('invite',beta,'localhost',18447,13011,[manager]);
  await start('portal',app,domain,8447,3011,[legacy],[{id:'original',environment:'production',name:'Original'}],
    [{subject:'legacy',businessId:'original',environment:'production'}]);
  const b=await api('login',200,{body:manager});
  assert.ok(b.cookie?.startsWith('__Host-mily_monitor=b.'));
  const s=(await api('session',200,b)).data;
  assert.equal(s.subject,'manager');
  assert.deepEqual((await api('businesses',200,b)).data.businesses,[]);
  assert.deepEqual((await api('intake',200,{...b,ref:s.sessionRef})).data.products,[]);
  assert.ok((await api('agent.zip',200,b)).data.equals(readFileSync(join(beta,'agent.zip'))));
  await api('businesses/original/production/overview',404,b);
  console.log('PASS invitation, empty scope, intake, ZIP and production isolation');
  const a=await api('login',200,{body:legacy});
  assert.equal((await api('session',200,a)).data.subject,'legacy');
  assert.equal((await api('businesses',200,a)).data.businesses[0].id,'original');
  await api('agent.zip',404,a);
  await api('logout',200,b);
  await api('session',401,b);
  await api('session',200,a);
  await api('logout',200,a);
  await api('session',401,a);
  console.log('PASS original login, scoped read, isolated logout and revocation');
}finally{
  for(const child of servers.reverse())if(child.exitCode===null&&child.signalCode===null){
    const done=once(child,'exit');child.kill('SIGTERM');await done;
  }
  rmSync(dir,{recursive:true,force:true});
}
