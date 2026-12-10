import { createHash } from 'node:crypto';
import { demand } from './policy.mjs';

/** Canonical upstream credential only; a digest must not acquire multiple spellings. */
export function credentialIdentity(token) {
  const match = typeof token === 'string' && /^([a-z][a-z0-9_]{0,127}):([A-Za-z0-9+/]{43}=)$/.exec(token);
  demand(match && Buffer.from(match[2], 'base64').toString('base64') === match[2], 401, 'invalid_upstream_session');
  return { subject: match[1], digest: createHash('sha256').update(token).digest('hex') };
}
