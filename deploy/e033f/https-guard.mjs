// E033-F direct HTTPS guard. Forked from the frozen E025 deployment input
// (SHA-256 04704800c48dc3f6b33c6e5aaf684c9113ff56b0baedd6915268dd3cd855fc60).
// This entry is compiled with the web service. Never patch an old signed worker.
import {BATCH_BYTES} from '../../tools/monitoring-kit/batch.mjs';
import {Server} from 'node:https';
import {createSecureContext} from 'node:tls';
import {createPrivateKey, X509Certificate} from 'node:crypto';
import {closeSync, constants, fstatSync, openSync, readFileSync, renameSync, writeSync} from 'node:fs';
import {resolve} from 'node:path';

const domain = 'mily.midimily.com';
const port = 8447;
const authority = domain + ':' + port;
const origin = 'https://' + authority;
const minute = 60_000;
const validAt = (pair, now) => pair.from <= now && now < pair.until;

export function validateCertificate({cert, key}, now = Date.now()) {
  const pem = cert.toString();
  const blocks = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;
  const chain = (pem.match(blocks) ?? []).map(block => new X509Certificate(block));
  const leaf = chain[0];
  // Require a DNS SAN, allowing a standard single-label wildcard. The deployment
  // tool verifies the public trust chain before publishing a new version.
  if (!leaf || pem.replace(blocks, '').trim() || leaf.ca ||
      !leaf.checkHost(domain, {subject: 'never', partialWildcards: false, multiLabelWildcards: false}))
    throw Error('Expected a TLS server certificate for the configured DNS name');
  const lifetime = {
    from: Math.max(...chain.map(c => Date.parse(c.validFrom))),
    until: Math.min(...chain.map(c => Date.parse(c.validTo)))
  };
  if (!validAt(lifetime, now)) throw Error('TLS certificate outside validity period');
  if (!leaf.checkPrivateKey(createPrivateKey(key))) throw Error('TLS private key mismatch');
  return lifetime;
}

function auditWriter(directory) {
  const file = resolve(directory, 'https-audit.jsonl');
  const {O_APPEND, O_CREAT, O_NOFOLLOW, O_NONBLOCK, O_WRONLY} = constants;
  function append(line) {
    const fd = openSync(file, O_APPEND | O_CREAT | O_NOFOLLOW | O_NONBLOCK | O_WRONLY, 0o600);
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid() || (st.mode & 0o077))
        throw Error('Untrusted HTTPS audit file');
      if (st.size + Buffer.byteLength(line) > 512 * 1024) return false;
      writeSync(fd, line);
      return true;
    } finally { closeSync(fd); }
  }
  let window = performance.now(), failures = 0, suppressed = 0, retryAt = 0;
  return (event, status) => {
    const now = performance.now();
    if (now - window >= minute) { window = now; failures = 0; }
    if (now < retryAt || (event === 'login_failure' && ++failures > 60)) {
      suppressed++;
      return;
    }
    // Fixed event names and numeric status only. Never log the URL, credentials,
    // IP address, request headers, or raw exceptions from the TLS library.
    const line = JSON.stringify({at: new Date().toISOString(), event, status, suppressed}) + '\n';
    try {
      if (!append(line)) { renameSync(file, file + '.1'); append(line); }
      suppressed = 0;
    } catch {
      retryAt = now + minute;
      suppressed++;
    }
  };
}

function loginLimiter() {
  // The application also retains its global in-flight and eight-per-minute cap.
  // Direct clients are identified solely by the socket, never forwarded headers.
  const clients = new Map();
  return address => {
    const now = performance.now();
    if (!address) return false;
    for (const [key, attempts] of clients)
      if (now - attempts.at(-1) >= minute) clients.delete(key);
    if (!clients.has(address) && clients.size >= 256) return false;
    const attempts = (clients.get(address) ?? []).filter(at => now - at < minute);
    if (attempts.length >= 5) return false;
    attempts.push(now);
    clients.set(address, attempts);
    return true;
  };
}

function checkedServer(options, handler, bindHost) {
  const directory = process.cwd();
  const site = JSON.parse(readFileSync(resolve(directory, 'config.json'), 'utf8'));
  if (site.origin !== origin || site.listenHost !== bindHost || site.port !== port || site.kernelPort !== 3011)
    throw Error('Unexpected platform endpoint');
  const audit = auditWriter(directory);
  const allowLogin = loginLimiter();
  const tls = {minVersion: 'TLSv1.2'};
  function pair({key, cert}) {
    const lifetime = validateCertificate({key, cert});
    const credentials = {...tls, key, cert};
    return {...lifetime, credentials, context: createSecureContext(credentials)};
  }
  let active = pair(options);
  const usable = () => validAt(active, Date.now());

  class Endpoint extends Server {
    listen(number, host, callback) {
      if (host !== bindHost || number !== port) throw Error('platform listener address mismatch');
      return super.listen({host, port, backlog: 128, exclusive: true}, callback);
    }
  }
  const server = new Endpoint({
    ...active.credentials, handshakeTimeout: 5_000, maxHeaderSize: 8192,
    requestTimeout: 5_000, headersTimeout: 5_000, connectionsCheckingInterval: 1_000,
    SNICallback(name, done) {
      if (name !== domain || !usable()) return done(Error('Platform TLS name or validity rejected'));
      done(null, active.context);
    }
  }, (req, res) => {
    const login = req.method === 'POST' && req.url === '/monitor/api/login';
    const auth = login || (req.method === 'POST' && req.url === '/monitor/api/password');
    if (login) res.once('finish', () => audit(res.statusCode === 200 ? 'login_success' : 'login_failure', res.statusCode));
    const refuse = status => {
      res.writeHead(status, {'Cache-Control': 'no-store', Connection: 'close',
        ...(status === 429 ? {'Retry-After': '60'} : {})});
      res.end();
    };
    if (!usable()) return refuse(503);
    if (req.socket.servername !== domain || req.headersDistinct.host?.length !== 1 ||
        req.headers.host !== authority) return refuse(421);
    if (req.headersDistinct.origin && (req.headersDistinct.origin.length !== 1 ||
        req.headers.origin !== origin)) return refuse(403);
    if (req.method !== 'GET' && req.method !== 'POST') return refuse(405);
    if (req.headersDistinct['transfer-encoding'] || req.headersDistinct['content-encoding'])
      return refuse(400);
    const length = req.headers['content-length'] ?? '0';
    const collector = req.method === 'POST' && ['/collector/v1/host', '/collector/v1/application'].includes(req.url);
    const batch = req.method === 'POST' && req.url === '/collector/v2/batches';
    const management = typeof MILY_INVITATION_CA!=='undefined' && req.method==='POST' &&
      (req.url.startsWith('/monitor/api/intake/') || req.url.startsWith('/monitor/api/businesses/')&&req.url.includes('/developer/'));
    if (!(management?/^\d{1,5}$/:/^\d{1,4}$/).test(length)) return refuse(400);
    if (Number(length) > (batch ? BATCH_BYTES : collector ? 4096 : auth ? 512 : management ? 12288 : 0))
      return refuse(batch ? 413 : 400);
    if (auth) {
      if (req.headers.origin !== origin || req.headers['sec-fetch-site'] !== 'same-origin' ||
          req.headers['x-mily-request'] !== 'monitor') return refuse(403);
      if (!allowLogin(req.socket.remoteAddress)) return refuse(429);
    }
    // Preserve the existing application-level checks, including authentication,
    // cross-scope authorization, collector/media-type rules and CSRF protection.
    return handler(req, res);
  });
  server.maxConnections = 96;
  server.keepAliveTimeout = 5_000;
  server.setTimeout(10_000);
  server.on('checkContinue', (_req, res) => {
    res.writeHead(417, {Connection: 'close'});
    res.end();
  });
  server.prependListener('connection', socket => { if (!usable()) socket.destroy(); });
  server.prependListener('secureConnection', socket => {
    if (!usable() || socket.servername !== domain) socket.destroy();
  });
  let failed = false;
  function refresh() {
    try {
      const cert = readFileSync(resolve(directory, 'tls-cert.pem'));
      const key = readFileSync(resolve(directory, 'tls-key.pem'));
      if (!cert.equals(active.credentials.cert) || !key.equals(active.credentials.key)) {
        // The symlink can switch between reads. Validate both before replacing
        // the existing context, then publish the new SNI pair synchronously.
        const next = pair({key, cert});
        server.setSecureContext(next.credentials);
        active = next;
        audit('tls_reloaded');
      }
      if (!usable()) throw Error('Expired TLS credentials');
      if (failed) audit('tls_recovered');
      failed = false;
    } catch {
      if (!failed) audit('tls_reload_failed');
      failed = true;
    }
  }
  const timer = setInterval(refresh, minute);
  timer.unref();
  server.once('close', () => clearInterval(timer));
  return server;
}

export function createServer(options, handler) {
  return checkedServer(options, handler, '0.0.0.0');
}

// Separate entry for isolated verification. It can never open a public listener.
export function createLoopbackServer(options, handler) {
  return checkedServer(options, handler, '127.0.0.1');
}
