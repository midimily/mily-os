import { newWebSocketRpcSession } from 'capnweb';
import { AccessError, demand } from './policy.mjs';

/** Fixed operator-supplied loopback origin: request input never selects an RPC destination. */
export function upstreamVerifier(origin) {
  const url = new URL(origin);
  demand(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.pathname === '/' &&
    !url.username && !url.password && !url.search && !url.hash, 500, 'invalid_upstream_origin');
  return async token => {
    const socket = new WebSocket(origin.replace('http:', 'ws:') + '/api');
    const api = newWebSocketRpcSession(socket);
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new AccessError(503, 'identity_unavailable')), 3000);
    });
    try {
      // Pipelining obtains only a profile, not a long-lived authenticated capability in this process.
      const profile = await Promise.race([api.authenticate(token).whoami(), timeout]);
      demand(profile?.type === 'user' && typeof profile.id === 'string' && profile.id.length > 0 && profile.id.length <= 128,
        503, 'invalid_identity_response');
      return profile.id;
    } catch (error) {
      if (error instanceof AccessError) throw error;
      if (error?.code === 'INVALID_SESSION_TOKEN' || error?.message === 'invalid session token') {
        throw new AccessError(401, 'invalid_upstream_session');
      }
      throw new AccessError(503, 'identity_unavailable');
    } finally {
      clearTimeout(timer);
      try { api[Symbol.dispose](); } finally { socket.close(); }
    }
  };
}

/** Read-only fresh ownership proof; no share key, role assertion, remote destination or cached stub. */
export function upstreamWorkspaceVerifier(origin) {
  upstreamVerifier(origin); // Same operator-supplied loopback boundary.
  return async (token, id) => {
    const socket = new WebSocket(origin.replace('http:', 'ws:') + '/api');
    const api = newWebSocketRpcSession(socket);
    const auth = api.authenticate(token);
    let timer;
    try {
      const [profile, metadata] = await Promise.race([
        Promise.all([auth.whoami(), auth.openWorkspace(id).getMetadata()]),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new AccessError(503,'workspace_unavailable')),3000); }),
      ]);
      demand(profile?.type === 'user' && typeof profile.id === 'string' && metadata?.id === id &&
        !Object.hasOwn(metadata,'owner') && metadata.role === 'build' && typeof metadata.title === 'string' &&
        metadata.title.length <= 256,404,'workspace_not_available');
      return { subject:profile.id, workspaceId:metadata.id, title:metadata.title };
    } catch (error) {
      if (error instanceof AccessError) throw error;
      if (error?.code === 'INVALID_SESSION_TOKEN' || error?.message === 'invalid session token') throw new AccessError(401,'invalid_upstream_session');
      if (error?.message === 'MILY_PRIVATE_DEPLOYMENT' || ['WORKSPACE_NOT_FOUND','WORKSPACE_ACCESS_DENIED','SHARE_LINKS_DISABLED'].includes(error?.code)) throw new AccessError(404,'workspace_not_available');
      throw new AccessError(503,'workspace_unavailable');
    } finally {
      clearTimeout(timer);
      // Disposing the session releases all pipelined capabilities, including auth/Workspace promises.
      try { api[Symbol.dispose](); } finally { socket.close(); }
    }
  };
}
