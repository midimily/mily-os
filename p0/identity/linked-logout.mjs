import { AccessError, demand } from './policy.mjs';

export function upstreamLogout(origin) {
  const url = new URL(origin);
  demand(url.origin === origin && url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port,
    500, 'invalid_upstream_origin');
  return async credential => {
    try {
      const response = await fetch(origin + '/api/session/logout', { method: 'POST', redirect: 'error',
        headers: { authorization: `Bearer ${credential}`, origin, 'sec-fetch-site': 'same-origin', 'x-mily-request': 'logout' },
        signal: AbortSignal.timeout(3000) });
      await response.body?.cancel();
      demand(response.status === 204, 503, 'workshop_logout_unconfirmed');
    } catch { throw new AccessError(503, 'workshop_logout_unconfirmed'); }
  };
}

export function linkedLogout(store, endUpstream) {
  return async credential => {
    const { confirmed } = store.beginCredentialLogout(credential);
    if (!confirmed) { await endUpstream(credential); store.confirmCredentialLogout(credential); }
    return { revoked: true };
  };
}
