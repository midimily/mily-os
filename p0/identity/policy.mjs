// P0 service policy only. The monitoring foundation packages remain runtime-free.
export const TICKET_SECONDS = 300;
export const SESSION_SECONDS = 8 * 60 * 60;
export const ISSUER = 'mily-p0-identity';
export const AUDIENCE = 'mily-p0-monitor-ui';
export const KEY_ID = 'p0-ed25519-v1';

export class AccessError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
export function demand(condition, status, code) {
  if (!condition) throw new AccessError(status, code);
}
export function identifier(value) {
  demand(typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.@-]{0,127}$/.test(value), 400, 'invalid_identifier');
  return value;
}
export function logoutRequestId(value) {
  demand(typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value), 400, 'invalid_logout_id');
  return value;
}
export function validateClaims(claims, now) {
  const keys = ['iss', 'aud', 'sub', 'jti', 'sessionId', 'epoch', 'iat', 'nbf', 'exp'];
  demand(claims && typeof claims === 'object' && Object.keys(claims).length === keys.length &&
    keys.every(key => Object.hasOwn(claims, key)), 401, 'invalid_ticket');
  demand(claims.iss === ISSUER && claims.aud === AUDIENCE &&
    typeof claims.sub === 'string' && claims.sub.length > 0 && claims.sub.length <= 128 &&
    ['jti', 'sessionId'].every(key => typeof claims[key] === 'string' && /^[a-f0-9-]{36}$/.test(claims[key])) &&
    ['epoch', 'iat', 'nbf', 'exp'].every(key => Number.isSafeInteger(claims[key])) &&
    claims.epoch >= 0 && claims.iat === claims.nbf && claims.exp - claims.iat === TICKET_SECONDS &&
    claims.iat <= now && now < claims.exp, 401, 'invalid_ticket');
  return claims;
}
