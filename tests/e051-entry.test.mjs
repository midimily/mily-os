import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {invitationGateway,betaAccount} from '../p0/platform/invitation-gateway.mjs';
import {COOKIE,setCookie} from '../p0/browser/policy.mjs';

const origin='https://mily.midimily.com:8447',token='t'.repeat(43),cookie=COOKIE+'=b.'+token;
function request(path,headers={},json){
  const req=Readable.from(json?[Buffer.from(json)]:[]);
  req.method=json?'POST':'GET';
  req.url=path;
  req.headers={'sec-fetch-site':'same-origin','x-mily-request':'monitor',cookie,origin,
    ...(json?{'content-length':String(Buffer.byteLength(json)),'content-type':'application/json'}:{}),...headers};
  req.headersDistinct={cookie:[req.headers.cookie]};
  return req;
}
function response(){
  return {headers:{},setHeader(k,v){this.headers[k]=v;},writeHead(s){this.status=s;},end(){}};
}
const ok={status:200,headers:{'content-type':'application/json'},bytes:Buffer.from('{}')};

test('shared login sends only designated Beta users to the invitation verifier and isolates the browser cookie',async()=>{
  assert.deepEqual(['manager','developer','reviewer','owner','original'].map(betaAccount),[true,true,true,false,false]);
  let calls=0;
  const gateway=invitationGateway(origin,'test-ca',async(ca,url,method,h,body)=>{
    calls++;
    assert.equal(ca,'test-ca');
    assert.equal(h.host,'localhost:18447');
    assert.equal(h.origin,'https://localhost:18447');
    assert.equal(h.cookie,undefined);
    assert.equal(h.authorization,undefined);
    assert.equal(JSON.parse(body).username,'manager');
    return {...ok,headers:{'set-cookie':[setCookie(token,600)]}};
  });
  const req=request('/monitor/api/login',{cookie:COOKIE+'='+'a'.repeat(43)},'{}');
  const res=response();
  assert.throws(()=>gateway.login(req,res,{username:'original'}));
  await gateway.login(req,res,{username:'manager'});
  assert.equal(calls,1);
  assert.equal(res.headers['Set-Cookie'],setCookie('b.'+token,600));
});

test('production API and collectors keep their original route, Beta remains fail-closed',async()=>{
  const paths=[];
  const gateway=invitationGateway(origin,'test',async(ca,path,method,h)=>{
    paths.push(path);
    assert.equal(h.cookie,COOKIE+'='+token);
    assert.equal(h['x-extra'],undefined);
    if(path.endsWith('session'))throw Error('upstream unavailable');
    return ok;
  });
  const local=[];
  const call=gateway.wrap((req)=>local.push(req.url));
  for(const path of ['/v2/plans/active','/collector/v1/host','/collector/v2/batches'])
    await call(request(path),response());
  await call(request('/monitor/api/session',{cookie:COOKIE+'='+'a'.repeat(43)}),response());
  const probe=async(path,expected,headers={},body)=>{
    const res=response();
    await call(request('/monitor/api/'+path,headers,body),res);
    assert.equal(res.status,expected);
  };
  await probe('session',503);
  await probe('businesses/other/production/overview',404);
  await probe('intake/project/test/pause',403,{origin:'https://example.invalid'},'{}');
  await probe('businesses',400,{authorization:'Bearer refused'});
  await probe('agent.zip',400,{cookie:cookie+'; '+cookie});
  await probe('businesses',403,{'sec-fetch-site':'cross-site'});
  await probe('agent.zip',200,{'x-extra':'unused'});
  await probe('intake/project/test/pause',200,{},'{}');
  assert.deepEqual(local,['/v2/plans/active','/collector/v1/host','/collector/v2/batches','/monitor/api/session']);
  assert.deepEqual(paths,['/monitor/api/session','/monitor/api/agent.zip','/monitor/api/intake/project/test/pause']);
});
