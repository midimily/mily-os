import { AccessError, demand } from '../identity/policy.mjs';

export const COOKIE = '__Host-mily_monitor';
export function loopback(value) {
  const url = new URL(value);
  demand(url.origin === value && url.protocol === 'http:' && url.hostname === '127.0.0.1' &&
    url.port && !url.username && !url.password, 500, 'invalid_service_origin');
  return value;
}
export function sessionCookie(headers) {
  const values = (headers.cookie ?? '').split(';').map(value => value.trim()).filter(value => value.split('=')[0] === COOKIE);
  demand(values.length <= 1, 400, 'ambiguous_session');
  if (!values.length) return null;
  const value = values[0].slice(COOKIE.length + 1);
  demand(/^[A-Za-z0-9_-]{43}$/.test(value), 401, 'invalid_session');
  return value;
}
export function setCookie(token, maxAge) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}
export function browserRequest(request, origin) {
  const h = request.headers;
  demand(h['sec-fetch-site'] === 'same-origin' && h['x-mily-request'] === 'monitor', 403, 'same_origin_required');
  demand(!h.origin || h.origin === origin, 403, 'same_origin_required');
  if (request.method === 'POST') demand(h.origin === origin, 403, 'same_origin_required');
  demand(!h['transfer-encoding'] && (!h['content-length'] || h['content-length'] === '0'), 400, 'body_not_allowed');
}
export function upstreamBearer(headers) {
  demand(typeof headers.authorization === 'string' && /^Bearer [a-z][a-z0-9_]{0,127}:[A-Za-z0-9+/]{43}=$/.test(headers.authorization), 401, 'workshop_login_required');
  return headers.authorization.slice(7);
}
/** Bound output and time; never accept request-selected destinations or forward browser headers. */
export async function coreRequest(origin, path, token, method = 'GET', logoutId, sessionRef, workshopCredential) {
  try {
    const response = await fetch(origin + '/monitor/v1/' + path, { method, headers: { authorization: `Bearer ${token}`,
      ...(logoutId ? { 'x-mily-logout-id': logoutId } : {}), ...(sessionRef ? { 'x-mily-session-ref': sessionRef } : {}),
      ...(workshopCredential ? { 'x-mily-workshop-credential': workshopCredential } : {}) },
      redirect: 'error', signal: AbortSignal.timeout(4500) });
    const reader = response.body.getReader();
    let bytes = 0, chunks = [];
    try {
      while (true) {
        const { done, value } = await reader.read(); if (done) break;
        bytes += value.length; demand(bytes <= 65536, 503, 'monitor_unavailable'); chunks.push(value);
      }
    } finally { await reader.cancel().catch(() => {}); }
    if (!response.ok) throw new AccessError([401, 403, 404].includes(response.status) ? response.status : 503,
      response.status === 401 ? 'session_invalid' : response.status === 404 ? 'business_not_found' : 'monitor_unavailable');
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    if (error instanceof AccessError) throw error;
    throw new AccessError(503, 'monitor_unavailable');
  }
}
