import { createServer, type Server as HttpServer } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { Server } from 'socket.io'
import {
  io as connectClient,
  type Socket as ClientSocket,
} from 'socket.io-client'
import type { RoomSnapshot } from '@afterhours/contracts'
import { registerSubtitleEvents } from './subtitles.js'
import { SubtitleStateStore } from '../services/subtitle-state.js'

const roomId = '11111111-1111-4111-8111-111111111111'
const mediaId = '22222222-2222-4222-8222-222222222222'
const subtitleId = '33333333-3333-4333-8333-333333333333'
const room: RoomSnapshot = {
  roomId,
  hostUserId: 'host',
  participants: [
    { userId: 'host', username: 'Host', isHost: true, online: true },
    { userId: 'viewer', username: 'Viewer', isHost: false, online: true },
  ],
  maxParticipants: 3,
  status: 'open',
}

type Context = {
  http: HttpServer
  io: Server
  clients: ClientSocket[]
  url: string
}
let active: Context | undefined

async function start() {
  const http = createServer()
  const io = new Server(http)
  const store = new SubtitleStateStore()
  store.setMedia(roomId, mediaId)
  io.use((socket, next) => {
    socket.data.userId = String(socket.handshake.auth.userId)
    next()
  })
  registerSubtitleEvents(io, async () => room, store)
  io.on('connection', (socket) => {
    if (socket.handshake.auth.joinRoom !== false) socket.join(roomId)
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const address = http.address()
  if (!address || typeof address === 'string')
    throw new Error('No local test port was assigned.')
  active = { http, io, clients: [], url: `http://127.0.0.1:${address.port}` }
  return active
}

async function connect(context: Context, userId: string, joinRoom = true) {
  const socket = connectClient(context.url, {
    auth: { userId, joinRoom },
    forceNew: true,
    reconnection: false,
  })
  context.clients.push(socket)
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve)
    socket.once('connect_error', reject)
  })
  return socket
}

function ack<T>(socket: ClientSocket, event: string, payload: unknown) {
  return new Promise<T>((resolve, reject) => {
    socket
      .timeout(2500)
      .emit(event, payload, (timeout: Error | null, result: T) => {
        if (timeout) reject(timeout)
        else resolve(result)
      })
  })
}

function nextState(socket: ClientSocket) {
  return new Promise<{
    subtitle: { subtitleId: string; revision: number } | null
    participants: Array<{ userId: string; status: string }>
  }>((resolve) => {
    socket.once('subtitle:state', resolve)
  })
}

afterEach(async () => {
  if (!active) return
  for (const socket of active.clients) socket.disconnect()
  await new Promise<void>((resolve) => active!.io.close(() => resolve()))
  active = undefined
})

describe('Socket.IO subtitle events', () => {
  it('allows host metadata selection, participant readiness, skip, and host removal', async () => {
    const context = await start()
    const host = await connect(context, 'host')
    const viewer = await connect(context, 'viewer')
    const metadata = {
      subtitleId,
      filename: 'film.en.srt',
      format: 'srt',
      language: 'en',
      sizeBytes: 128,
      fingerprint: 'a'.repeat(64),
    }
    const stateEvent = nextState(viewer)
    const selected = await ack<{ ok: boolean; value?: { revision: number } }>(
      host,
      'subtitle:select',
      {
        roomId,
        mediaId,
        subtitle: metadata,
      },
    )
    expect(selected.ok).toBe(true)
    const published = await stateEvent
    expect(published.subtitle).toMatchObject({ subtitleId, revision: 2 })
    expect(JSON.stringify(published)).not.toContain('contents')

    const spoofed = await ack<{ ok: boolean }>(viewer, 'subtitle:ready', {
      roomId,
      subtitleId,
      revision: 2,
      status: 'ready',
      userId: 'host',
    })
    expect(spoofed.ok).toBe(false)

    const readyEvent = nextState(host)
    const ready = await ack<{ ok: boolean }>(viewer, 'subtitle:ready', {
      roomId,
      subtitleId,
      revision: 2,
      status: 'ready',
    })
    expect(ready.ok).toBe(true)
    expect(
      (await readyEvent).participants.find(
        (participant) => participant.userId === 'viewer',
      )?.status,
    ).toBe('ready')

    expect(
      await ack<{ ok: boolean; error?: { code: string } }>(
        viewer,
        'subtitle:select',
        {
          roomId,
          mediaId,
          subtitle: metadata,
        },
      ),
    ).toMatchObject({ ok: false, error: { code: 'NOT_HOST' } })

    const removedEvent = nextState(viewer)
    expect(
      await ack<{ ok: boolean }>(host, 'subtitle:select', {
        roomId,
        mediaId,
        subtitle: null,
      }),
    ).toMatchObject({ ok: true })
    expect(await removedEvent).toMatchObject({
      subtitle: null,
      participants: [{ status: 'skipped' }, { status: 'skipped' }],
    })
  })

  it('rejects unaffiliated sockets and malformed event payloads', async () => {
    const context = await start()
    const outsider = await connect(context, 'outsider', false)
    expect(
      await ack<{ ok: boolean; error?: { code: string } }>(
        outsider,
        'subtitle:select',
        {
          roomId,
          mediaId,
          subtitle: null,
        },
      ),
    ).toMatchObject({ ok: false, error: { code: 'NOT_IN_ROOM' } })
    const host = await connect(context, 'host')
    expect(
      await ack<{ ok: boolean; error?: { code: string } }>(
        host,
        'subtitle:select',
        {
          roomId,
          mediaId,
          subtitle: {
            subtitleId,
            filename: 'x.srt',
            format: 'srt',
            language: null,
            sizeBytes: 0,
            fingerprint: 'bad',
          },
        },
      ),
    ).toMatchObject({ ok: false, error: { code: 'SUBTITLE_NOT_CURRENT' } })
  })
})
