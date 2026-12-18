// Docker-only HTTPS test; synthetic Product and installation, real signed E021 sampler/queues.
// Both listeners, all request targets and the temporary CA are isolated in the test container.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {once} from 'node:events';
import {readFileSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:https';
import {createServer as http} from 'node:http';
import {HostReceiver} from './E029-B/p0/collector/receiver.mjs';
import {prepareProduct} from './E029-B/scripts/release/e029/product.mjs';
import {IdentityStore} from './E029-B/p0/identity/store.mjs';
import {readBusinessMonitoring} from './readback/monitoring.mjs';
import {mkdirSync} from 'node:fs';

const run=promisify(execFile);
const base=process.argv[2], sandbox=process.cwd();
process.umask(0o077);
mkdirSync('db');
const user='operator';
const old=new IdentityStore('db/identity.sqlite');
old.enroll({subjects:[user],businesses:[{id:'vite-ai',name:'vite-ai',environment:'test'}],
  grants:[{subject:user,businessId:'vite-ai',environment:'test'}]});
old.close();
new HostReceiver('db/receiver.sqlite').close();
const options={source:sandbox+'/db',operation:'enroll',subject:user};
const preview=prepareProduct(options);
prepareProduct({...options,expected:preview.revision,destination:sandbox+'/candidate'});
const token=readFileSync('candidate/A/installation-token.txt','utf8');
const receiver=new HostReceiver('candidate/B/receiver.sqlite');
const auth=new IdentityStore('candidate/B/identity.sqlite');
const service=http((req,res)=>{
  const live=req.url==='/api/v1/health/live';
  res.writeHead(live||req.url==='/api/v1/health/ready'?200:404,{'content-type':'application/json'});
  res.end(JSON.stringify(live?{status:'ok',service:'product'}:{status:'ok',database:'business_ready'}));
});
const server=createServer({cert:readFileSync('cert'),key:readFileSync('key')},async(req,res)=>{
  if(req.method!=='POST'||req.headers.authorization!=='Bearer '+token){res.writeHead(401).end();return;}
  let body='';
  for await (const b of req)body+=b;
  const msg=JSON.parse(body);
  const result=req.url==='/collector/v1/host'?receiver.accept(token,msg):
    req.url==='/collector/v1/application'?receiver.acceptApplication(token,msg):null;
  res.writeHead(result?200:404,{'content-type':'application/json'}).end(JSON.stringify(result));
});
try {
  service.listen(3002,'127.0.0.1'); await once(service,'listening');
  server.listen(8447,'127.0.0.1'); await once(server,'listening');
  const cfg=JSON.parse(readFileSync(base+'/collector.json'));
  assert.deepEqual(cfg,JSON.parse(readFileSync('candidate/A/collector.json')));
  const test={...cfg,endpoint:'https://127.0.0.1:8447/collector/v1/host',stateDirectory:sandbox+'/queue',
    caFile:sandbox+'/cert',credentialFile:sandbox+'/candidate/A/installation-token.txt'};
  writeFileSync('local.json',JSON.stringify(test));
  const {stdout}=await run(base+'/agent/bin/node',[base+'/agent/app/collector.mjs','once',sandbox+'/local.json'],{timeout:75000});
  const receipt=JSON.parse(stdout);
  assert.equal(receipt.acknowledged,true);
  assert.equal(receipt.application.acknowledged,1);
  assert.equal(receipt.queued+receipt.application.queued,0);
  const session=auth.redeem(auth.issue(user,user+':'+Buffer.alloc(32,3).toString('base64'))).token;
  const scope={businessId:'vite-ai',environment:'production'};
  const host=await readBusinessMonitoring(auth,receiver,session,scope);
  const app=await readBusinessMonitoring(auth,{read:(s,t)=>receiver.readApplication(s,t)},session,scope);
  const testHost=await readBusinessMonitoring(auth,receiver,session,{...scope,environment:'test'});
  assert.equal(testHost.coverage.fresh,0);
  assert.equal(host.coverage.fresh,5);
  assert.equal(app.checks.filter(c=>['live','ready'].includes(c.checkId)&&c.status==='pass').length,2);
  assert.equal(app.health,'unknown');
  console.log(JSON.stringify({test:'isolated HTTPS',host:host.coverage.fresh,application:app.coverage.fresh,
    testHost:testHost.coverage.fresh,confirmedStreams:2,systemd:'not_checked'}));
} finally {server.close();service.close();receiver.close();auth.close();}
