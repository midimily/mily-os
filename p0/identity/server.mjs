import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { SignJWT, jwtVerify, importPKCS8, importSPKI } from 'jose';
import { IdentityStore } from './store.mjs';
import { AccessError, AUDIENCE, ISSUER, KEY_ID, demand } from './policy.mjs';
import { MonitoringStore } from './monitoring-store.mjs';
import { readWorkspaceMonitoring, readBusinessMonitoring } from './monitoring.mjs';
import { readWorkspace } from './workspace.mjs';
import { upstreamVerifier, upstreamWorkspaceVerifier } from './upstream.mjs';
import { linkedLogout, upstreamLogout } from './linked-logout.mjs';
import { revocationClient } from './revocation-client.mjs';
import { syncDueRevocations } from './sync-work.mjs';
import { setTimeout as delay } from 'node:timers/promises';

process.umask(0o077);
const config = JSON.parse(await readFile('identity-config.json', 'utf8'));
const privateKey = await importPKCS8(await readFile('identity-private.pem', 'utf8'), 'EdDSA');
const publicKey = await importSPKI(await readFile('identity-public.pem', 'utf8'), 'EdDSA');
const store = new IdentityStore('identity.sqlite');
const observations = new MonitoringStore('monitoring.sqlite');
const verifyIdentity = upstreamVerifier(config.upstreamOrigin);
const verifyWorkspace = upstreamWorkspaceVerifier(config.upstreamOrigin);
const endLinkedSession = linkedLogout(store, upstreamLogout(config.upstreamOrigin));
const sendRevocation = config.selfServiceLogout === true
  ? revocationClient(config.controlOrigin, (await readFile('revocation-key.txt', 'utf8')).trim()) : null;
const shutdown = new AbortController();
const syncLoop = sendRevocation ? (async () => {
  while (!shutdown.signal.aborted) {
    try { await syncDueRevocations(store, sendRevocation, shutdown.signal); } catch { /* No data release or false completion on read failure. */ }
    try { await delay(1000, undefined, { signal: shutdown.signal }); } catch { /* shutdown */ }
  }
})() : Promise.resolve();

function bearer(request) {
  const value = request.headers.authorization;
  demand(typeof value === 'string' && /^Bearer [A-Za-z0-9_.:@+/=-]{1,4096}$/.test(value), 401, 'credential_required');
  return value.slice(7);
}
async function emptyRequest(request) {
  // Auth and read routes have no client-supplied roles, subject, scopes, origin or SQL.
  demand(!request.headers['transfer-encoding'] && (!request.headers['content-length'] || request.headers['content-length'] === '0'),
    400, 'body_not_allowed');
  for await (const chunk of request) demand(chunk.length === 0, 400, 'body_not_allowed');
}
const server = createServer({ maxHeaderSize: 8192, requestTimeout: 5000, headersTimeout: 5000 }, async (request, response) => {
  response.setHeader('Content-Type', 'application/json');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    // Private core: browser traffic is handled by the separate HTTPS adapter.
    demand(!request.headers.origin && !request.headers.cookie && !request.headers['sec-fetch-site'], 403, 'browser_flow_not_enabled');
    const url = new URL(request.url, 'http://127.0.0.1');
    demand(!url.search && !request.url.startsWith('//') && request.url.startsWith('/'), 400, 'invalid_request');
    await emptyRequest(request);
    const token = bearer(request);
    let result;
    if (request.method === 'POST' && url.pathname === '/monitor/v1/auth/ticket') {
      const fence = store.authorizationFence();
      const subject = await verifyIdentity(token);
      const claims = store.issue(subject, token, fence);
      result = { ticket: await new SignJWT(claims).setProtectedHeader({ alg: 'EdDSA', typ: 'JWT', kid: KEY_ID }).sign(privateKey),
        expiresAt: claims.exp };
    } else if (request.method === 'POST' && url.pathname === '/monitor/v1/auth/session') {
      let verified;
      try {
        verified = await jwtVerify(token, publicKey, { algorithms: ['EdDSA'], issuer: ISSUER, audience: AUDIENCE,
          typ: 'JWT', requiredClaims: ['exp', 'iat', 'nbf', 'sub', 'jti', 'sessionId', 'epoch'] });
      } catch { throw new AccessError(401, 'invalid_ticket'); }
      demand(verified.protectedHeader.kid === KEY_ID && Object.keys(verified.protectedHeader).length === 3, 401, 'invalid_ticket');
      result = store.redeem(verified.payload);
    } else if (request.method === 'POST' && url.pathname === '/monitor/v1/auth/workshop-logout') {
      result = await endLinkedSession(token);
    } else if (['GET', 'POST'].includes(request.method) && url.pathname === '/monitor/v1/auth/logout-all') {
      demand(sendRevocation, 503, 'logout_all_not_configured');
      const id = request.headers['x-mily-logout-id'];
      result = request.method === 'POST' ? store.logoutAll(token, id, request.headers['x-mily-session-ref']) : store.logoutAllStatus(token, id);
    } else if (request.method === 'GET' && url.pathname === '/monitor/v1/auth/session') {
      result = { ...store.describeSession(token), capabilities: { logoutAll: !!sendRevocation } };
    } else if (request.method === 'POST' && url.pathname === '/monitor/v1/auth/logout') {
      store.logout(token); result = { revoked: true };
    } else if (request.method === 'GET' && /^\/monitor\/v1\/workspaces\/[A-Za-z0-9_-]{1,128}\/monitoring$/.test(url.pathname)) {
      result = await readWorkspaceMonitoring(store,verifyWorkspace,observations,token,url.pathname.split('/').at(-2),request.headers['x-mily-workshop-credential']);
    } else if (request.method === 'GET' && url.pathname === '/monitor/v1/workspaces') {
      result = { workspaces:store.listWorkspaces(token) };
    } else if (request.method === 'GET' && /^\/monitor\/v1\/workspaces\/[A-Za-z0-9_-]{1,128}$/.test(url.pathname)) {
      result = await readWorkspace(store,verifyWorkspace,token,url.pathname.split('/').at(-1),request.headers['x-mily-workshop-credential']);
    } else if (request.method === 'GET' && /^\/monitor\/v1\/businesses\/[A-Za-z0-9][A-Za-z0-9_.@-]{0,127}\/[A-Za-z0-9][A-Za-z0-9_.@-]{0,127}\/monitoring$/.test(url.pathname)) {
      const parts=url.pathname.split('/');
      result=await readBusinessMonitoring(store,observations,token,{businessId:parts[4],environment:parts[5]});
    } else if (request.method === 'GET' && url.pathname === '/monitor/v1/businesses') {
      result = { businesses: store.readBusinesses(token) };
    } else if (request.method === 'GET' && /^\/monitor\/v1\/businesses\/[^/]+\/[^/]+$/.test(url.pathname)) {
      const [, , , , businessId, environment] = url.pathname.split('/');
      result = store.readBusinesses(token, { businessId, environment });
    } else throw new AccessError(404, 'route_not_found');
    response.writeHead(result?.status === 'pending' ? 202 : 200); response.end(JSON.stringify(result));
  } catch (error) {
    // Fixed codes only: never serialize upstream errors, headers, request bodies or credentials.
    response.writeHead(error instanceof AccessError ? error.status : 503, { Connection: 'close' });
    response.end(JSON.stringify({ error: error instanceof AccessError ? error.code : 'monitor_unavailable' }));
  }
});
server.maxRequestsPerSocket = 100;
server.listen(0, '127.0.0.1', () => process.stdout.write(JSON.stringify({ event: 'listen', port: server.address().port }) + '\n'));
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
  shutdown.abort();
  server.close(async () => { await syncLoop; observations.close(); store.close(); process.exitCode = 0; });
  server.closeAllConnections();
});
