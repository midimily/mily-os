// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { RpcStub } from 'capnweb'
import type { PublicApi } from '@gadgets/workshop-shared/api'
import { useAuth } from './useAuth'
import { PENDING_LOGOUT_KEY } from './features/auth/serverLogout'
vi.mock('./features/auth/serverLogout', async importOriginal => ({...await importOriginal<typeof import('./features/auth/serverLogout')>(), resetSessionConnection: vi.fn()}))
vi.mock('./errorReporting', () => ({setReportedUserId: vi.fn()}))
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true
const roots: Root[] = [], elements: HTMLDivElement[] = [], states: ReturnType<typeof useAuth>[] = []
const api = {authenticate: () => ({whoami: async () => ({type: 'user', id: 'alice', name: 'P0 Alice'}), onRpcBroken: () => {}, [Symbol.dispose]: () => {}})} as unknown as RpcStub<PublicApi>
async function mount() {
  const index = states.length; states.push(undefined!)
  const Consumer = () => {states[index] = useAuth(api); return null}
  const element = document.createElement('div'); document.body.append(element); elements.push(element)
  const root = createRoot(element); roots.push(root)
  await act(async () => root.render(<Consumer />)); return index
}
afterEach(() => {act(() => roots.splice(0).forEach(root => root.unmount())); elements.splice(0).forEach(element => element.remove()); states.length = 0; localStorage.clear(); sessionStorage.clear(); vi.unstubAllGlobals()})

it('waits for a cookie-free server acknowledgement before clearing the credential', async () => {
  localStorage.setItem('authToken', 'first-token'); const index = await mount()
  let resolve!: (value: Response) => void
  const fetcher = vi.fn(() => new Promise<Response>(yes => {resolve = yes})); vi.stubGlobal('fetch', fetcher)
  let operation!: Promise<void>; await act(async () => {operation = states[index].logout()})
  expect(states[index].logoutStatus).toBe('pending'); expect(states[index].isAuthenticated).toBe(false)
  expect(localStorage.getItem('authToken')).toBe('first-token')
  expect(fetcher).toHaveBeenCalledWith('/api/session/logout', expect.objectContaining({credentials:'omit', redirect:'error', method:'POST', headers: {Authorization:'Bearer first-token', 'X-Mily-Request':'logout'}}))
  await act(async () => {resolve(new Response(null, {status:204})); await operation})
  expect(states[index].logoutStatus).toBe('idle'); expect(localStorage.getItem('authToken')).toBeNull(); expect(sessionStorage.getItem(PENDING_LOGOUT_KEY)).toBeNull()
})
it('a failed or non-204 response survives remount and can be retried', async () => {
  localStorage.setItem('authToken', 'first-token'); const index = await mount()
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null,{status:200})))
  await act(async () => states[index].logout())
  expect(states[index].logoutStatus).toBe('failed'); expect(sessionStorage.getItem(PENDING_LOGOUT_KEY)).toBe('first-token')
  const second = await mount(); expect(states[second].logoutStatus).toBe('failed'); expect(states[second].isAuthenticated).toBe(false)
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null,{status:204})))
  await act(async () => states[second].logout())
  for (const state of states) {expect(state.isAuthenticated).toBe(false); expect(state.logoutStatus).toBe('idle')}
  expect(localStorage.getItem('authToken')).toBeNull()
})
it('network failure never reports a successful server logout', async () => {
  localStorage.setItem('authToken', 'first-token'); const index = await mount()
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network failed')))
  await act(async () => states[index].logout())
  expect(states[index].logoutStatus).toBe('failed'); expect(localStorage.getItem('authToken')).toBe('first-token')
})
it('duplicate clicks share one in-flight request', async () => {
  localStorage.setItem('authToken', 'first-token'); const index = await mount()
  let resolve!: (value: Response) => void
  const fetcher = vi.fn(() => new Promise<Response>(yes => {resolve = yes})); vi.stubGlobal('fetch', fetcher)
  let operation!: Promise<void>; await act(async () => {operation = states[index].logout(); void states[index].logout()})
  expect(fetcher).toHaveBeenCalledTimes(1)
  await act(async () => {resolve(new Response(null,{status:204})); await operation})
})
it('late acknowledgement for an older credential preserves a newer login', async () => {
  localStorage.setItem('authToken', 'first-token'); const index = await mount()
  let resolve!: (value: Response) => void
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(yes => {resolve = yes})))
  let operation!: Promise<void>; await act(async () => {operation = states[index].logout()})
  localStorage.setItem('authToken','second-token'); await act(async () => states[index].login('second-token'))
  await act(async () => {resolve(new Response(null,{status:204})); await operation})
  expect(localStorage.getItem('authToken')).toBe('second-token'); expect(states[index].isAuthenticated).toBe(true)
})
it('late failure for an older credential does not replace a newer authenticated UI', async () => {
  localStorage.setItem('authToken','first-token'); const index = await mount()
  let reject!: (error: Error) => void
  vi.stubGlobal('fetch',vi.fn(()=>new Promise<Response>((_yes,no)=>{reject=no})))
  let operation!: Promise<void>; await act(async()=>{operation=states[index].logout()})
  localStorage.setItem('authToken','second-token'); await act(async()=>states[index].login('second-token'))
  await act(async()=>{reject(new Error('late failure')); await operation})
  expect(localStorage.getItem('authToken')).toBe('second-token'); expect(states[index].isAuthenticated).toBe(true)
})
it('retrying an older pending exit completes without clearing the newer session', async () => {
  localStorage.setItem('authToken','first-token'); const index = await mount()
  vi.stubGlobal('fetch',vi.fn().mockRejectedValue(new Error('failed')))
  await act(async()=>states[index].logout())
  localStorage.setItem('authToken','second-token'); await act(async()=>states[index].login('second-token'))
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response(null,{status:204})))
  await act(async()=>states[index].logout())
  expect(states[index].logoutStatus).toBe('idle'); expect(states[index].isAuthenticated).toBe(true)
  expect(localStorage.getItem('authToken')).toBe('second-token'); expect(sessionStorage.getItem(PENDING_LOGOUT_KEY)).toBeNull()
})
