import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { Server } from 'socket.io'
import { io as connect, type Socket } from 'socket.io-client'
import { afterEach, expect, it, vi } from 'vitest'
import type { RoomAck, RoomSnapshot } from '@foyer/contracts'
import { roomManagement } from '../services/room-management.js'
import { registerRoomEvents } from './rooms.js'
import * as playback from './playback.js'

vi.mock('../services/supabase.js', () => ({ supabaseAdmin: {} }))

const clients: Socket[] = []
let io: Server
afterEach(async () => {
  for (const client of clients.splice(0)) client.disconnect()
  await io.close()
  vi.restoreAllMocks()
})

function gate() {
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  return { release, pending }
}

async function setup(persistent = false) {
  const http = createServer()
  io = new Server(http)
  io.use((socket, next) => {
    socket.data.userId = socket.handshake.auth.userId
    next()
  })
  registerRoomEvents(io)
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const address = http.address()
  if (!address || typeof address === 'string') throw Error('No listener')
  const { port } = address
  const roomId = randomUUID()
  const owner = randomUUID()
  const seats = new Set<string>()
  const snapshot = (): RoomSnapshot => ({
    roomId,
    persistent,
    hostUserId: [...seats][0] ?? owner,
    maxParticipants: 3,
    participants: [...seats].map((userId, i) => ({
      userId,
      username: 'Ada',
      isHost: !i,
      online: true,
    })),
    status: seats.size || persistent ? 'open' : 'closed',
  })
  const join = vi
    .spyOn(roomManagement, 'join')
    .mockImplementation(async (id) => {
      seats.add(id)
      return snapshot()
    })
  const leave = vi
    .spyOn(roomManagement, 'leave')
    .mockImplementation(async (id) => {
      seats.delete(id)
      return snapshot()
    })
  const disconnect = vi
    .spyOn(roomManagement, 'disconnect')
    .mockImplementation(async () => snapshot())
  const read = vi
    .spyOn(roomManagement, 'snapshot')
    .mockImplementation(async () => snapshot())
  const clear = vi.spyOn(playback, 'clearPlaybackRoom')
  async function tab(userId = owner) {
    const c = connect('http://127.0.0.1:' + port, {
      auth: { userId },
      forceNew: true,
      reconnection: false,
    })
    clients.push(c)
    await new Promise<void>((resolve, reject) =>
      c.once('connect', resolve).once('connect_error', reject),
    )
    return {
      join: () =>
        c.timeout(3000).emitWithAck('room:join', {
          roomId,
          username: 'Ada',
        }) as Promise<RoomAck>,
      leave: () =>
        c
          .timeout(3000)
          .emitWithAck('room:leave', { roomId }) as Promise<RoomAck>,
      drop: () => c.disconnect(),
    }
  }
  const a = await tab()
  expect(await a.join()).toMatchObject({ ok: true })
  const b = await tab()
  return {
    a,
    b,
    tab,
    owner,
    roomId,
    join,
    leave,
    read,
    disconnect,
    clear,
    seats,
    snapshot,
  }
}

it('serializes two same-user leaves across a slow snapshot and closes the last seat once', async () => {
  const r = await setup()
  await r.b.join()
  const barrier = gate()
  r.read.mockImplementation(async () => {
    await barrier.pending
    return r.snapshot()
  })
  const both = Promise.all([r.a.leave(), r.b.leave()])
  await vi.waitFor(() => expect(r.read).toHaveBeenCalled())
  barrier.release()
  const replies = await both
  expect(replies.every((reply) => reply.ok)).toBe(true)
  expect(r.leave).toHaveBeenCalledTimes(1)
  expect(r.leave).toHaveBeenCalledWith(r.owner, r.roomId)
  expect(r.seats.size).toBe(0)
  expect(r.clear).toHaveBeenCalledTimes(1)
  expect(r.clear).toHaveBeenCalledWith(r.roomId)
})

it('keeps the other tab online until its own leave and passes on the host', async () => {
  const r = await setup()
  await r.b.join()
  const nextHost = randomUUID()
  const guest = await r.tab(nextHost)
  await guest.join()
  expect(await r.a.leave()).toMatchObject({
    ok: true,
    room: { hostUserId: r.owner },
  })
  expect(r.leave).not.toHaveBeenCalled()
  expect(await r.b.leave()).toMatchObject({
    ok: true,
    room: { hostUserId: nextHost },
  })
  expect(r.seats.has(nextHost)).toBe(true)
  expect(r.clear).not.toHaveBeenCalled()
})

it('finishes a durable departure before re-admitting a returning tab, even if the first socket drops', async () => {
  const r = await setup(true)
  const barrier = gate()
  r.leave.mockImplementationOnce(async (id) => {
    await barrier.pending
    r.seats.delete(id)
    return r.snapshot()
  })
  const leaving = r.a.leave().catch(() => undefined)
  await vi.waitFor(() => expect(r.leave).toHaveBeenCalled())
  r.a.drop()
  const returning = r.b.join()
  await vi.waitFor(() => expect(io.sockets.sockets.size).toBe(1))
  barrier.release()
  expect(await returning).toMatchObject({
    ok: true,
    room: { persistent: true },
  })
  await leaving
  expect(r.seats.has(r.owner)).toBe(true)
  expect(r.disconnect).not.toHaveBeenCalled()
  expect(r.clear).toHaveBeenCalledTimes(1)
})

it('shortens the lease when a socket disappears during admission and does not strand the queue on errors', async () => {
  const r = await setup()
  r.leave.mockRejectedValueOnce(new Error('temporary database failure'))
  expect(await r.a.leave()).toMatchObject({ ok: false })
  const barrier = gate()
  const other = await r.tab(randomUUID())
  r.join.mockImplementationOnce(async (id) => {
    await barrier.pending
    r.seats.add(id)
    return r.snapshot()
  })
  const joining = other.join().catch(() => undefined)
  await vi.waitFor(() => expect(r.join).toHaveBeenCalledTimes(2))
  other.drop()
  await vi.waitFor(() => expect(io.sockets.sockets.size).toBe(2))
  barrier.release()
  await joining
  await vi.waitFor(() => expect(r.disconnect).toHaveBeenCalledTimes(1))
  expect(await r.a.leave()).toMatchObject({ ok: true })
})

it('preserves the lease on partial disconnect and orders final grace before rejoin', async () => {
  const r = await setup()
  await r.b.join()
  r.a.drop()
  await vi.waitFor(() => expect(io.sockets.sockets.size).toBe(1))
  const barrier = gate()
  r.disconnect.mockImplementationOnce(async () => {
    await barrier.pending
    return r.snapshot()
  })
  const next = await r.tab()
  r.b.drop()
  await vi.waitFor(() => expect(r.disconnect).toHaveBeenCalledTimes(1))
  const returning = next.join()
  barrier.release()
  expect(await returning).toMatchObject({ ok: true })
  expect(r.disconnect).toHaveBeenCalledTimes(1)
  expect(r.leave).not.toHaveBeenCalled()
})
