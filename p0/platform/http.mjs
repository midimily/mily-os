// Loopback-only interoperability lab. Not mounted by alpha or permitted by the public edge.
import {dashboard} from './dashboard.mjs';
import {startPulse} from './self-check.mjs';
import {createServer} from 'node:http';
import {BATCH_BYTES} from '../../tools/monitoring-kit/batch.mjs';
import {PROPOSAL_BYTES} from '../../tools/monitoring-kit/exchange.mjs';
import {parseJson} from '../../tools/monitoring-kit/input.mjs';

function requireInput(ok, code) { if (!ok) throw Error(code); }
function reply(res,status,body) {
  res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','connection':'close'});
  res.end(JSON.stringify(body)+'\n');
}
const codes = {
  unauthorized:401,grant_revoked:403,role_denied:403,scope_denied:403,source_denied:403,resource_denied:403,
  required_definition_missing:403,change_not_found:404,route_not_found:404,
  base_conflict:409,revision_conflict:409,decision_conflict:409,no_active_plan:409,
  batch_conflict:409,sequence_too_old:409,sample_conflict:409,plan_mismatch:409,
  clock_regression:503,overlapping_window:409,proposal_too_large:413,batch_too_large:413,payload_too_large:413,quota_exceeded:429,write_limit:429,
  stream_capacity:429,change_capacity:429,series_capacity:429
};

async function handle(registry, req) {
  const h=req.headers;
  requireInput(req.socket.remoteAddress==='127.0.0.1' &&
    h.host==='127.0.0.1:'+req.socket.localPort && req.headersDistinct.host?.length===1 &&
    !['origin','cookie','sec-fetch-site','transfer-encoding','content-encoding'].some(k=>Object.hasOwn(h,k)),
    'invalid_request');
  const key=/^Bearer ([a-f0-9]{64})$/.exec(h.authorization ?? '')?.[1];
  requireInput(key && req.headersDistinct.authorization?.length===1,'unauthorized');
  const post=req.method==='POST', path=req.url;
  const change=/^\/v2\/changes\/([a-f0-9]{64})(?:\/(review|approve|reject))?$/.exec(path);
  if (post && (path==='/v2/changes' || path==='/collector/v2/batches')) {
    const limit=path==='/v2/changes'?PROPOSAL_BYTES:BATCH_BYTES;
    requireInput(req.headersDistinct['content-type']?.length===1 && h['content-type']==='application/json' && /^[1-9][0-9]{0,6}$/.test(h['content-length']),'invalid_request');
    requireInput(Number(h['content-length'])<=limit,'payload_too_large');
    const chunks=[];
    let bytes=0;
    for await (const chunk of req) {
      bytes+=chunk.length;
      requireInput(bytes<=limit,'payload_too_large');
      chunks.push(chunk);
    }
    requireInput(bytes===Number(h['content-length']),'invalid_request');
    const value=parseJson(Buffer.concat(chunks));
    return path==='/v2/changes' ? registry.propose(key,value) : registry.accept(key,value);
  }
  requireInput(!h['content-length'] || h['content-length']==='0','invalid_request');
  if (post && change && ['approve','reject'].includes(change[2])) return registry.decide(key,change[1],change[2]);
  if (req.method==='GET') {
    if (path==='/v2/plans/active') return registry.status(key);
    if (path==='/v2/self-check') return registry.selfCheck(key);
    if (path==='/v2/reception') return registry.reception(key);
    if (path==='/v2/dashboard') return dashboard(registry.dashboard(key));
    if (path==='/v2/metrics') return registry.read(key);
    if (path==='/v2/insights') return registry.explain(key);
    if (change && !change[2]) return registry.status(key,change[1]);
    if (change?.[2]==='review') return registry.inspect(key,change[1]);
  }
  throw Error('route_not_found');
}

export function createLabServer(registry) {
  const server=createServer({maxHeaderSize:4096,headersTimeout:5000,requestTimeout:10000,
    connectionsCheckingInterval:1000}, async(req,res)=>{
    try {
      const value=await handle(registry,req);
      if(typeof value==='string'&&req.url==='/v2/dashboard') {
        res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store',
          'x-content-type-options':'nosniff','referrer-policy':'no-referrer','connection':'close',
          'content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"});
        res.end(value);
      } else reply(res,200,value);
    }
    catch (err) {
      const reason=err instanceof Error && /^[a-z][a-z0-9_]{1,79}$/.test(err.message) ? err.message : 'service_unavailable';
      const status=Object.hasOwn(codes,reason) ? codes[reason] : reason==='service_unavailable'?503:400;
      reply(res,status,{error:reason});
    }
  });
  server.once('listening',()=>{
    const stop=startPulse(registry);
    server.once('close',stop);
  });
  server.maxConnections=8;
  return server;
}

export async function openLab(registry) {
  const server=createLabServer(registry);
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(0,'127.0.0.1',()=>{server.off('error',reject);resolve()});
  });
  return {origin:'http://127.0.0.1:'+server.address().port,close:()=>new Promise((resolve,reject)=>{
    server.close(err=>err?reject(err):resolve());
    server.closeAllConnections();
  })};
}
