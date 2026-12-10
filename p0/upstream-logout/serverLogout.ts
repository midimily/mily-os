export const PENDING_LOGOUT_KEY = 'mily.pendingLogout'

export const endServerSession = async (token: string): Promise<void> => {
  const response = await fetch('/api/session/logout', {
    method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store',
    headers: {Authorization: `Bearer ${token}`, 'X-Mily-Request': 'logout'},
    signal: AbortSignal.timeout(5000),
  })
  if (response.status !== 204) throw new Error('Server sign out was not confirmed')
}

export const LOGOUT_EVENT = 'mily:session-logout'
export type LogoutEvent = {status: 'pending' | 'failed' | 'confirmed'; token: string}
export const publishLogout = (detail: LogoutEvent) => window.dispatchEvent(new CustomEvent(LOGOUT_EVENT, {detail}))

// A fresh document also drops the old authenticated WebSocket and every client-held capability.
export const resetSessionConnection = () => window.location.reload()
