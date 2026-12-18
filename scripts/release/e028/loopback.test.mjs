import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {product} from '../../../deploy/e028/inspect-a.mjs';

const unit = async () => ({state:'running', pid:'123', invocation:'a'.repeat(32)});
const owner = async () => 'matched';
test('E028 A checks Product JSON on loopback, detects a gateway and never follows a redirect', async t => {
  const paths = [];
  let mode = 'gateway';
  const server = createServer((req,res) => {
    assert.equal(req.method, 'GET');
    assert.equal(req.headers.authorization, undefined);
    paths.push(req.url);
    res.setHeader('content-type', 'application/json');
    if (mode === 'redirect') { res.writeHead(302,{location:'/unexpected'}); res.end(); return; }
    const live = req.url.endsWith('live');
    if (!live && mode === 'down') res.statusCode = 503;
    res.end(JSON.stringify({status:'ok', private:'not-for-report',
      ...(live ? {service:mode === 'gateway' ? 'gateway' : 'product'} : {database:'business_ready'})}));
  });
  t.after(() => server.close());
  server.listen(0,'127.0.0.1');
  await once(server, 'listening');
  const check = () => product(server.address().port, unit, owner);
  assert.equal((await check()).live, 'invalid');
  mode = 'redirect';
  assert.equal((await check()).live, 'redirect');
  assert.deepEqual(paths, ['/api/v1/health/live','/api/v1/health/live']);
  mode = 'down';
  assert.equal((await check()).ready, 'http_status');
  mode = 'product';
  const report = await check();
  assert.equal(report.ready, 'matched');
  assert.ok(!JSON.stringify(report).includes('not-for-report'));
  assert.deepEqual(paths.slice(-2), ['/api/v1/health/live','/api/v1/health/ready']);
});
