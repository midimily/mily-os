import { createServer } from 'node:https';
import { request as httpRequest } from 'node:http';
import { readFile } from 'node:fs/promises';
import { AccessError, demand, logoutRequestId } from '../identity/policy.mjs';
import { loopback, sessionCookie, setCookie, browserRequest, upstreamBearer, coreRequest } from './policy.mjs';

process.umask(0o077);
const config = JSON.parse(await readFile('browser-config.json', 'utf8'));
const upstream = loopback(config.upstreamOrigin), monitor = loopback(config.monitorOrigin);
const assets = new Map(await Promise.all(['index.html', 'app.js', 'style.css'].map(async name => [name, await readFile(`browser-assets/${name}`)])));
let origin;
const sockets = new Set();
const server = createServer({ key: await readFile('browser-key.pem'), cert: await readFile('browser-cert.pem'),
  minVersion: 'TLSv1.2', maxHeaderSize: 8192, requestTimeout: 6000, headersTimeout: 5000 }, async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Frame-Options', 'DENY');
  try {
    demand(request.headers.host === new URL(origin).host, 421, 'invalid_host');
    demand(request.url.startsWith('/') && !request.url.startsWith('//'), 400, 'invalid_request');
    const url = new URL(request.url, origin);
    if (url.pathname.startsWith('/monitor')) {
      // Exact raw paths reject encoded/slash/dot variants and query-based token transport.
      demand(request.url === url.pathname && !url.search, 400, 'invalid_request');
      const asset = { '/monitor/': ['index.html', 'text/html; charset=utf-8'],
        '/monitor/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/monitor/style.css': ['style.css', 'text/css; charset=utf-8'] }[url.pathname];
      if (asset && request.method === 'GET') {
        response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
        response.writeHead(200, { 'Content-Type': asset[1] }); response.end(assets.get(asset[0])); return;
      }
      browserRequest(request, origin);
      for await (const chunk of request) demand(chunk.length === 0, 400, 'body_not_allowed');
      const token = sessionCookie(request.headers);
      const call = (path, method = 'GET') => {
        demand(token, 401, 'session_required'); return coreRequest(monitor, path, token, method);
      };
      let result;
      if (request.method === 'POST' && url.pathname === '/monitor/api/login') {
        const credential = upstreamBearer(request.headers);
        if (token) {
          try { await call('auth/session'); throw new AccessError(409, 'monitor_session_exists'); }
          catch (error) { if (error.status !== 401) throw error; }
        }
        const { ticket } = await coreRequest(monitor, 'auth/ticket', credential, 'POST');
        const session = await coreRequest(monitor, 'auth/session', ticket, 'POST');
        demand(/^[A-Za-z0-9_-]{43}$/.test(session.token) && Number.isSafeInteger(session.expiresAt), 503, 'monitor_unavailable');
        response.setHeader('Set-Cookie', setCookie(session.token, Math.max(0, session.expiresAt - Math.floor(Date.now() / 1000))));
        result = { authenticated: true };
      } else if (request.method === 'GET' && /^\/monitor\/api\/workspaces\/[A-Za-z0-9_-]{1,128}(?:\/monitoring)?$/.test(url.pathname)) {
        demand(token,401,'session_required');
        result = await coreRequest(monitor,url.pathname.slice('/monitor/api/'.length),token,'GET',undefined,undefined,upstreamBearer(request.headers));
      } else {
        demand(!request.headers.authorization, 400, 'bearer_not_allowed');
        if (['GET', 'POST'].includes(request.method) && url.pathname === '/monitor/api/logout-all') {
          demand(token, 401, 'session_required');
          result = await coreRequest(monitor, 'auth/logout-all', token, request.method, logoutRequestId(request.headers['x-mily-logout-id']),
            request.method === 'POST' ? logoutRequestId(request.headers['x-mily-session-ref']) : undefined);
          demand(['pending', 'complete'].includes(result.status), 503, 'monitor_unavailable');
          // Retain cookies: a late acknowledgement must not erase a newer login in another tab.
        } else if (request.method === 'POST' && url.pathname === '/monitor/api/logout') {
          // A lost acknowledgement is retryable: 401 proves the supplied session is already unusable.
          if (token) try { await call('auth/logout', 'POST'); } catch (error) { if (error.status !== 401) throw error; }
          response.setHeader('Set-Cookie', setCookie('', 0)); response.writeHead(204); response.end(); return;
        } else if (request.method === 'GET' && url.pathname === '/monitor/api/session') result = await call('auth/session');
        else if (request.method === 'GET' && url.pathname === '/monitor/api/workspaces') result = await call('workspaces');
        else if (request.method === 'GET' && /^\/monitor\/api\/businesses\/[A-Za-z0-9][A-Za-z0-9_.@-]{0,127}\/[A-Za-z0-9][A-Za-z0-9_.@-]{0,127}\/monitoring$/.test(url.pathname)) {
          result = await call(url.pathname.slice('/monitor/api/'.length));
        }
        else if (request.method === 'GET' && /^\/monitor\/api\/businesses(?:\/[A-Za-z0-9_.@-]{1,128}\/[A-Za-z0-9_.@-]{1,128})?$/.test(url.pathname)) {
          result = await call(url.pathname.slice('/monitor/api/'.length));
        } else throw new AccessError(404, 'route_not_found');
      }
      response.writeHead(result?.status === 'pending' ? 202 : 200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(result)); return;
    }
    if (request.url === '/api/session/logout' && request.method === 'POST') {
      demand(request.headers['x-mily-request'] === 'logout', 403, 'same_origin_required');
      browserRequest({ method: request.method, headers: { ...request.headers, 'x-mily-request': 'monitor' } }, origin);
      for await (const chunk of request) demand(chunk.length === 0, 400, 'body_not_allowed');
      await coreRequest(monitor, 'auth/workshop-logout', upstreamBearer(request.headers), 'POST');
      // The request may omit cookies or carry a different credential's monitor session. Never clear that cookie.
      response.writeHead(204); response.end(); return;
    }
    // The private identity/control ports are never proxy destinations. Only fixed internal calls are allowed.
    demand(['GET', 'HEAD'].includes(request.method) || (request.method === 'POST' && request.url === '/api/session/logout'), 405, 'method_not_allowed');
    demand(!request.headers.origin || request.headers.origin === origin, 403, 'same_origin_required');
    demand(!request.headers['sec-fetch-site'] || ['same-origin', 'none'].includes(request.headers['sec-fetch-site']), 403, 'same_origin_required');
    if (request.method === 'POST') demand(request.headers.origin === origin && request.headers['sec-fetch-site'] === 'same-origin', 403, 'same_origin_required');
    const headers = {};
    for (const name of ['accept', 'content-type', 'content-length', 'authorization', 'x-mily-request', 'sec-fetch-site']) {
      if (request.headers[name]) headers[name] = request.headers[name];
    }
    if (request.headers.origin) headers.origin = upstream;
    const proxy = httpRequest(upstream + request.url, { method: request.method, headers }, remote => {
      // No cookies from the workshop may overwrite the adapter's __Host session.
      for (const name of ['content-type', 'content-length', 'content-encoding']) if (remote.headers[name]) response.setHeader(name, remote.headers[name]);
      response.writeHead(remote.statusCode); remote.pipe(response);
      remote.on('error', () => response.destroy());
    });
    proxy.setTimeout(5000, () => proxy.destroy());
    proxy.on('error', () => { if (!response.headersSent) { response.writeHead(503); response.end('workshop_unavailable'); } else response.destroy(); });
    response.on('close', () => proxy.destroy()); request.pipe(proxy);
  } catch (error) {
    response.writeHead(error instanceof AccessError ? error.status : 503, { 'Content-Type': 'application/json', Connection: 'close' });
    response.end(JSON.stringify({ error: error instanceof AccessError ? error.code : 'monitor_unavailable' }));
  }
});
server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
server.on('upgrade', (request, socket, head) => {
  // Browsers authenticate on the existing guarded Cap'n Web transport. Never forward cookies or bearer headers.
  if (request.url !== '/api' || request.headers.host !== new URL(origin).host || request.headers.origin !== origin ||
      request.headers.upgrade?.toLowerCase() !== 'websocket') { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
  const headers = { connection: 'Upgrade', upgrade: 'websocket', origin: upstream };
  for (const name of ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol']) if (request.headers[name]) headers[name] = request.headers[name];
  const proxy = httpRequest(upstream + '/api', { headers });
  const timer = setTimeout(() => proxy.destroy(), 5000);
  proxy.on('upgrade', (remote, upstreamSocket, upstreamHead) => {
    clearTimeout(timer);
    const lines = ['HTTP/1.1 101 Switching Protocols'];
    for (const name of ['upgrade', 'connection', 'sec-websocket-accept', 'sec-websocket-protocol']) if (remote.headers[name]) lines.push(`${name}: ${remote.headers[name]}`);
    socket.write(lines.join('\r\n') + '\r\n\r\n');
    if (upstreamHead.length) socket.write(upstreamHead); if (head.length) upstreamSocket.write(head);
    socket.pipe(upstreamSocket).pipe(socket);
    upstreamSocket.on('error', () => socket.destroy()); socket.on('error', () => upstreamSocket.destroy());
    socket.on('close', () => upstreamSocket.destroy()); upstreamSocket.on('close', () => socket.destroy());
  });
  proxy.on('response', remote => { remote.resume(); socket.destroy(); });
  proxy.on('error', () => socket.destroy()); socket.on('close', () => { clearTimeout(timer); proxy.destroy(); }); proxy.end();
});
server.listen(0, '127.0.0.1', () => {
  origin = `https://127.0.0.1:${server.address().port}`;
  process.stdout.write(JSON.stringify({ event: 'listen', port: server.address().port }) + '\n');
});
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
  server.close(); for (const socket of sockets) socket.destroy();
});
