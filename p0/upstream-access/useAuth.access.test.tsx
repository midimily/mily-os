// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { RpcStub } from 'capnweb'
import type { PublicApi, AiChatAuthorInfo } from '@gadgets/workshop-shared/api'
import { useAuth } from './useAuth'

vi.mock('./errorReporting', () => ({ setReportedUserId: vi.fn() }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root, element: HTMLDivElement, state: ReturnType<typeof useAuth>
const person: AiChatAuthorInfo = { type: 'user', id: 'alice', name: 'P0 Alice' }
const requests: { resolve: (value: AiChatAuthorInfo) => void; reject: (error: Error) => void; breakRpc: () => void }[] = []
const api = { authenticate: () => {
  let resolve!: (value: AiChatAuthorInfo) => void, reject!: (error: Error) => void
  const identity = new Promise<AiChatAuthorInfo>((yes, no) => { resolve = yes; reject = no })
  const callbacks: (() => void)[] = []
  requests.push({ resolve, reject, breakRpc: () => callbacks.forEach(callback => callback()) })
  return { whoami: () => identity, onRpcBroken: (callback: () => void) => callbacks.push(callback), [Symbol.dispose]: () => {} }
} } as unknown as RpcStub<PublicApi>
const Consumer = () => { state = useAuth(api); return null }
async function mount() {
  element = document.createElement('div'); document.body.append(element); root = createRoot(element)
  localStorage.setItem('authToken', 'first-token')
  await act(async () => root.render(<Consumer />))
}
afterEach(() => { act(() => root?.unmount()); element?.remove(); requests.length = 0; localStorage.clear() })

it('does not expose an authenticated UI until the server verifies the identity', async () => {
  await mount(); expect(state.isAuthenticated).toBe(false); expect(state.isLoading).toBe(true)
  await act(async () => requests[0].resolve(person))
  expect(state.isAuthenticated).toBe(true); expect(state.isLoading).toBe(false)
})
it('removes a rejected stored credential and shows an authentication error', async () => {
  await mount(); await act(async () => requests[0].reject(new Error('disabled')))
  expect(state.isAuthenticated).toBe(false); expect(state.error).toMatch(/could not be verified/)
  expect(localStorage.getItem('authToken')).toBeNull()
})
it('a broken connection cannot be resurrected by a pending successful identity', async () => {
  await mount(); await act(async () => requests[0].breakRpc())
  await act(async () => requests[0].resolve(person))
  expect(state.isAuthenticated).toBe(false); expect(state.error).toBeTruthy()
  expect(localStorage.getItem('authToken')).toBeNull()
})
it('an old rejection or broken connection cannot clear a newer login', async () => {
  await mount(); localStorage.setItem('authToken', 'second-token')
  await act(async () => state.login('second-token'))
  await act(async () => requests[1].resolve(person))
  await act(async () => { requests[0].reject(new Error('stale')); requests[0].breakRpc() })
  expect(state.isAuthenticated).toBe(true); expect(state.error).toBeNull()
  expect(localStorage.getItem('authToken')).toBe('second-token')
})
it('a successful answer after logout cannot sign the user back in', async () => {
  await mount(); await act(async () => state.logout())
  await act(async () => requests[0].resolve(person))
  expect(state.isAuthenticated).toBe(false); expect(state.isLoading).toBe(false)
  expect(localStorage.getItem('authToken')).toBeNull()
})
