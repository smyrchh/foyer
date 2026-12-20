import { expect, it, vi } from 'vitest'
import { getOrCreateSession } from './auth'

const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  signInAnonymously: vi.fn(),
}))
vi.mock('./supabase', () => ({ supabase: { auth } }))

it('shares pending sign-in, retries after a failure and reads refreshed sessions', async () => {
  auth.getSession.mockResolvedValue({ data: { session: null } })
  auth.signInAnonymously.mockResolvedValueOnce({ error: new Error('Offline') })
  const first = getOrCreateSession()
  expect(getOrCreateSession()).toBe(first)
  await expect(first).rejects.toThrow('Offline')
  expect(auth.signInAnonymously).toHaveBeenCalledTimes(1)

  const session = { user: { id: 'member' } }
  auth.signInAnonymously.mockResolvedValueOnce({ data: { session } })
  await expect(getOrCreateSession()).resolves.toBe(session)
  const refreshed = { ...session }
  auth.getSession.mockResolvedValueOnce({ data: { session: refreshed } })
  await expect(getOrCreateSession()).resolves.toBe(refreshed)
  expect(auth.signInAnonymously).toHaveBeenCalledTimes(2)
})
