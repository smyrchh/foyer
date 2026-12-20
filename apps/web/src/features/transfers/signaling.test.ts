import { afterEach, expect, it, vi } from 'vitest'
import type { FeatureAck, LeaseGrant } from '@afterhours/contracts'
import type { RoomSocket } from '../../lib/room-socket'
import { Signaling } from './signaling'

afterEach(() => {
  vi.useRealTimers()
})

function fixture() {
  vi.useFakeTimers()
  const roomId = crypto.randomUUID()
  const self = crypto.randomUUID()
  const peer = {
    userId: crypto.randomUUID(),
    session: crypto.randomUUID(),
    remainingMs: 12000,
  }
  const events = {
    change: vi.fn(),
    signal: vi.fn(),
    rejoined: vi.fn(),
    expired: vi.fn(),
  }
  const listeners = new Map<string, (data: unknown) => void>()
  const socket = {
    id: 'first',
    connected: true,
    timeout() {
      return this
    },
    on(key: string, fn: (data: unknown) => void) {
      listeners.set(key, fn)
      return this
    },
    off(key: string) {
      listeners.delete(key)
      return this
    },
    emit(
      _key: string,
      _data: unknown,
      ack: (err: null, reply: FeatureAck<LeaseGrant>) => void,
    ) {
      ack(null, { ok: true, value: { remainingMs: 20000, peers: [peer] } })
    },
  }
  const client = new Signaling(roomId, self, events)
  client.bind(socket as unknown as RoomSocket)
  return { socket, client, events, peer, roomId, self, listeners }
}

it('allows a short signaling outage but expires either participant independently', () => {
  const { socket, client, events, peer, listeners } = fixture()
  socket.connected = false
  vi.advanceTimersByTime(11000)
  expect(client.has(peer.userId)).toBe(true)
  vi.advanceTimersByTime(1000)
  expect(client.has(peer.userId)).toBe(false)
  expect(events.change).toHaveBeenLastCalledWith(peer.userId, false)
  expect(events.expired).not.toHaveBeenCalled()
  vi.advanceTimersByTime(8000)
  expect(events.expired).toHaveBeenCalledOnce()
  const original = client.lease.session
  socket.id = 'reconnected'
  socket.connected = true
  listeners.get('room:joined')?.({})
  expect(client.lease.session).toBe(original)
  expect(client.has(peer.userId)).toBe(true)
  client.bind()
  expect(vi.getTimerCount()).toBe(0)
  expect(listeners.size).toBe(0)
})

it('rejects replay, stale page sessions, wrong destinations and invalid versions', () => {
  const { client, events, peer, roomId, self, listeners } = fixture()
  const signal = listeners.get('transfer:signal')!
  const message = {
    roomId,
    to: self,
    target: client.lease.session,
    from: peer.userId,
    session: peer.session,
    version: 1,
    sequence: 2,
    body: { type: 'connect' },
  }
  signal(message)
  for (const patch of [
    {},
    { sequence: 1 },
    { sequence: 3, target: crypto.randomUUID() },
    { sequence: 3, to: peer.userId },
    { sequence: 4, version: 2 },
  ])
    signal({ ...message, ...patch })
  const session = crypto.randomUUID()
  listeners.get('transfer:peer')?.({ ...peer, roomId, session })
  signal({ ...message, sequence: 5 })
  expect(events.signal).toHaveBeenCalledTimes(1)
  signal({ ...message, session, sequence: 1 })
  expect(events.signal).toHaveBeenCalledTimes(2)
  client.bind()
})
