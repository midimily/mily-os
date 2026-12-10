import { SignJWT, jwtVerify } from 'jose';
import { AccessError, demand } from './policy.mjs';

/** Fixed private control origin and a dedicated shared key; no user session can call this. */
export function revocationClient(origin, keyHex) {
  const url = new URL(origin);
  demand(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.pathname === '/' &&
    !url.username && !url.password && !url.search && !url.hash && /^[a-f0-9]{64}$/.test(keyHex), 500, 'invalid_control_config');
  const key = Buffer.from(keyHex, 'hex');
  return async job => {
    const now = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({ revision: job.revision, operation: job.operation })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT', kid: 'p0-revocation-v1' })
      .setIssuer('mily-monitor-control').setAudience('mily-workshop-control').setSubject(job.subject)
      .setJti(job.commandId).setIssuedAt(now).setExpirationTime(now + 30).sign(key);
    let response;
    try { response = await fetch(new URL('/revoke', origin), { method: 'POST', headers: { Authorization: `Bearer ${token}` },
      redirect: 'error', signal: AbortSignal.timeout(3000) }); }
    catch { throw new AccessError(503, 'upstream_unavailable'); }
    if (!response.ok) { await response.body?.cancel(); throw new AccessError(503, 'upstream_refused'); }
    try {
      // Bound response bytes; never accept a plaintext or caller-reflected confirmation.
      let body = '';
      for await (const chunk of response.body) {
        body += Buffer.from(chunk).toString('utf8');
        if (body.length > 4096) throw new Error('Receipt too large');
      }
      const data = JSON.parse(body);
      const { payload: p, protectedHeader: h } = await jwtVerify(data.receipt, key,
        { algorithms: ['HS256'], issuer: 'mily-workshop-control', audience: 'mily-monitor-control', typ: 'JWT',
          requiredClaims: ['sub', 'jti', 'iat', 'exp', 'revision', 'operation', 'status'] });
      demand(Object.keys(p).sort().join() === 'aud,exp,iat,iss,jti,operation,revision,status,sub' &&
        Object.keys(h).sort().join() === 'alg,kid,typ' && h.kid === 'p0-revocation-v1' &&
        Number.isSafeInteger(p.iat) && Number.isSafeInteger(p.exp) && p.exp - p.iat === 30 && p.iat <= Math.floor(Date.now() / 1000) &&
        p.sub === job.subject && p.jti === job.commandId && p.revision === job.revision &&
        p.operation === job.operation && p.status === 'applied', 503, 'receipt_invalid');
      return p;
    } catch { throw new AccessError(503, 'receipt_invalid'); }
  };
}
