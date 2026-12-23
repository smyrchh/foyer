import { createServer, type Server as HttpServer } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { Server } from 'socket.io'
import {
  io as connectClient,
  type Socket as ClientSocket,
} from 'socket.io-client'
import type { RoomSnapshot } from '@foyer/contracts'
import { registerMusicEvents } from './music.js'
import { MusicStore } from '../services/music-state.js'
import type {
  FeatureAck,
  MusicState,
  PlaybackSyncResponse,
} from '@foyer/contracts'
import { registerPlaybackEvents } from './playback.js'
import { PlaybackStateStore } from '../services/playback-state.js'

const roomId = '6ba7b810-9dad-11d1-80b4-00c04fd430c8'
const currentRoom: RoomSnapshot = {
  roomId,
  hostUserId: 'host-user',
  participants: [
    { userId: 'host-user', username: 'Host', isHost: true, online: true },
    { userId: 'viewer-user', username: 'Viewer', isHost: false, online: true },
    { userId: 'late-user', username: 'Late', isHost: false, online: true },
  ],
  maxParticipants: 3,
  status: 'open',
}
const metadata = {
  filename: 'film.mp4',
  sizeBytes: 2048,
  mimeType: 'video/mp4' as const,
  durationSeconds: 140,
  fingerprint: 'b'.repeat(64),
}

type TestContext = {
  http: HttpServer
  io: Server
  clients: ClientSocket[]
  url: string
}
let active: TestContext | undefined

async function startServer(): Promise<TestContext> {
  const http = createServer()
  const io = new Server(http)
  io.use((socket, next) => {
    socket.data.userId = String(socket.handshake.auth.userId)
    next()
  })
  registerMusicEvents(io, async () => currentRoom, new MusicStore())
  registerPlaybackEvents(io, async () => currentRoom, new PlaybackStateStore())
  io.on('connection', (socket) => {
    if (socket.handshake.auth.joinRoom === false) return
    socket.join(roomId)
    socket.data.activeRoom = roomId
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const address = http.address()
  if (!address || typeof address === 'string')
    throw new Error('No local test port was assigned.')
  active = { http, io, clients: [], url: `http://127.0.0.1:${address.port}` }
  return active
}

async function client(context: TestContext, userId: string) {
  const socket = connectClient(context.url, {
    auth: { userId },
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

function ack<T>(
  socket: ClientSocket,
  event: string,
  input: unknown,
): Promise<T> {
  return new Promise((resolve, reject) => {
    socket
      .timeout(3000)
      .emit(event, input, (timeout: Error | null, result: T) => {
        if (timeout) reject(timeout)
        else resolve(result)
      })
  })
}

function nextEvent<T>(socket: ClientSocket, event: string) {
  return new Promise<T>((resolve) => socket.once(event, resolve))
}

afterEach(async () => {
  if (!active) return
  for (const socket of active.clients) socket.disconnect()
  await new Promise<void>((resolve) => active!.io.close(() => resolve()))
  active = undefined
})

describe('Socket.IO playback event integration', () => {
  it('publishes selected media, gates readiness, rejects viewer controls and syncs late joiners', async () => {
    const context = await startServer()
    const host = await client(context, 'host-user')
    const viewer = await client(context, 'viewer-user')

    const mediaBroadcast = nextEvent<{ media: { mediaId: string } }>(
      viewer,
      'media:state',
    )
    const selected = await ack<{
      ok: boolean
      value?: { mediaState: { media: { mediaId: string } } }
    }>(host, 'media:select', { roomId, media: metadata })
    expect(selected.ok).toBe(true)
    const broadcast = await mediaBroadcast
    const mediaId = selected.value!.mediaState.media.mediaId
    expect(broadcast.media.mediaId).toBe(mediaId)

    const blocked = await ack<{ ok: boolean; error?: { code: string } }>(
      host,
      'playback:command',
      {
        roomId,
        mediaId,
        expectedRevision: 1,
        action: 'play',
        positionSeconds: 3,
      },
    )
    expect(blocked).toMatchObject({
      ok: false,
      error: { code: 'HOST_NOT_READY' },
    })

    await ack(viewer, 'media:ready', { roomId, mediaId, status: 'ready' })
    await ack(host, 'media:ready', { roomId, mediaId, status: 'ready' })
    const viewerPlayback = nextEvent<{ isPlaying: boolean; revision: number }>(
      viewer,
      'playback:state',
    )
    const played = await ack<{
      ok: boolean
      value: { isPlaying: boolean; revision: number }
    }>(host, 'playback:command', {
      roomId,
      mediaId,
      expectedRevision: 1,
      action: 'play',
      positionSeconds: 31,
    })
    expect(played).toMatchObject({
      ok: true,
      value: { isPlaying: true, positionSeconds: 31 },
    })
    expect(await viewerPlayback).toMatchObject({ isPlaying: true, revision: 2 })

    const pausedState = nextEvent<{ isPlaying: boolean; revision: number }>(
      viewer,
      'playback:state',
    )
    await ack(host, 'playback:command', {
      roomId,
      mediaId,
      expectedRevision: 2,
      action: 'pause',
      positionSeconds: 36,
    })
    expect(await pausedState).toMatchObject({ isPlaying: false, revision: 3 })
    const soughtState = nextEvent<{
      isPlaying: boolean
      positionSeconds: number
      revision: number
    }>(viewer, 'playback:state')
    await ack(host, 'playback:command', {
      roomId,
      mediaId,
      expectedRevision: 3,
      action: 'seek',
      positionSeconds: 55,
    })
    expect(await soughtState).toMatchObject({
      isPlaying: false,
      positionSeconds: 55,
      revision: 4,
    })
    await ack(host, 'playback:command', {
      roomId,
      mediaId,
      expectedRevision: 4,
      action: 'play',
      positionSeconds: 55,
    })

    const forbidden = await ack<{ ok: boolean; error?: { code: string } }>(
      viewer,
      'playback:command',
      {
        roomId,
        mediaId,
        expectedRevision: 5,
        action: 'pause',
        positionSeconds: 31,
        host: true,
        userId: 'host-user',
      },
    )
    expect(forbidden).toMatchObject({ ok: false, error: { code: 'NOT_HOST' } })

    expect(
      await ack<{ ok: boolean; error?: { code: string } }>(
        host,
        'playback:command',
        {
          roomId,
          mediaId,
          expectedRevision: 1,
          action: 'pause',
          positionSeconds: 15,
        },
      ),
    ).toMatchObject({ ok: false, error: { code: 'STALE_PLAYBACK' } })

    const late = await client(context, 'late-user')
    const synced = nextEvent<{
      playback: { isPlaying: boolean; positionSeconds: number }
    }>(late, 'playback:sync-response')
    late.emit('playback:sync', { roomId, clientSentAt: Date.now() })
    expect(await synced).toMatchObject({
      playback: { isPlaying: true, positionSeconds: 55 },
    })

    const replacementState = nextEvent<{
      media: { mediaId: string } | null
      participants: Array<{ userId: string; status: string }>
    }>(viewer, 'media:state')
    const replaced = await ack<{
      ok: boolean
      value: {
        mediaState: {
          media: { mediaId: string }
          participants: Array<{ userId: string; status: string }>
        }
        playback: {
          isPlaying: boolean
          positionSeconds: number
          revision: number
        }
      }
    }>(host, 'media:select', {
      roomId,
      media: {
        ...metadata,
        filename: 'replacement.webm',
        mimeType: 'video/webm',
        fingerprint: 'c'.repeat(64),
      },
    })
    const replacementBroadcast = await replacementState
    expect(replacementBroadcast.media?.mediaId).toBe(
      replaced.value.mediaState.media.mediaId,
    )
    expect(replacementBroadcast.participants).toEqual([
      { userId: 'host-user', status: 'checking' },
      { userId: 'viewer-user', status: 'waiting' },
      { userId: 'late-user', status: 'waiting' },
    ])
    expect(replaced.value.playback).toMatchObject({
      isPlaying: false,
      positionSeconds: 0,
      revision: 6,
    })
  })

  it('rejects malformed media and playback payloads', async () => {
    const context = await startServer()
    const host = await client(context, 'host-user')
    expect(
      await ack<{ ok: boolean; error?: { code: string } }>(
        host,
        'media:select',
        {
          roomId,
          media: { ...metadata, fingerprint: 'not-a-sha256' },
        },
      ),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_MEDIA' } })
    expect(
      await ack<{ ok: boolean; error?: { code: string } }>(
        host,
        'playback:command',
        {
          roomId,
          action: 'seek',
          positionSeconds: -1,
        },
      ),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_COMMAND' } })
  })

  it('rejects a valid playback command from a socket outside the room', async () => {
    const context = await startServer()
    const outsider = connectClient(context.url, {
      auth: { userId: 'outsider', joinRoom: false },
      forceNew: true,
      reconnection: false,
    })
    context.clients.push(outsider)
    await new Promise<void>((resolve, reject) => {
      outsider.once('connect', resolve)
      outsider.once('connect_error', reject)
    })
    expect(
      await ack<{ ok: boolean; error?: { code: string } }>(
        outsider,
        'playback:command',
        {
          roomId,
          mediaId: '6ba7b811-9dad-11d1-80b4-00c04fd430c8',
          expectedRevision: 0,
          action: 'pause',
          positionSeconds: 1,
        },
      ),
    ).toMatchObject({ ok: false, error: { code: 'NOT_IN_ROOM' } })
  })
})

it('shares peer queue changes, rejects concurrent edits and restores the queue independently of video', async () => {
  const ctx = await startServer()
  const a = await client(ctx, 'host-user'),
    b = await client(ctx, 'viewer-user')
  async function sync(s: ClientSocket) {
    const reply = await ack<FeatureAck<{ state: MusicState }>>(
      s,
      'music:sync',
      { roomId },
    )
    if (!reply.ok) throw new Error(reply.error.message)
    return reply.value.state
  }
  const initial = await sync(a)
  const request = {
    roomId,
    serverSessionId: initial.serverSessionId,
    revision: 0,
    action: {
      type: 'add',
      tracks: [
        {
          title: 'Song',
          album: '',
          artist: '',
          duration: 3,
          fingerprint: 'a'.repeat(64),
        },
      ],
    },
  }
  const replies = await Promise.all(
    [a, b].map((s) => ack<FeatureAck<null>>(s, 'music:command', request)),
  )
  expect(replies.filter((r) => r.ok)).toHaveLength(1)
  expect(
    (
      await ack<FeatureAck<null>>(b, 'music:command', {
        ...request,
        revision: 1,
        bytes: 'forbidden',
      })
    ).ok,
  ).toBe(false)
  b.disconnect()
  const rejoined = await client(ctx, 'viewer-user')
  expect((await sync(rejoined)).queue).toHaveLength(1)
  const outsider = await client(ctx, 'not-a-member')
  expect(
    (await ack<FeatureAck<null>>(outsider, 'music:sync', { roomId })).ok,
  ).toBe(false)
  const snapshot = nextEvent<PlaybackSyncResponse>(a, 'playback:sync-response')
  a.emit('playback:sync', { roomId, clientSentAt: Date.now() })
  expect(await snapshot).toMatchObject({
    playback: { revision: 0, mediaId: null },
    subtitleState: { subtitle: null },
  })
})

it('requires the current host, session, revision and selection to clear room media', async () => {
  const context = await startServer()
  const host = await client(context, 'host-user')
  const viewer = await client(context, 'viewer-user')
  const {
    value: { playback },
  } = await ack<{ value: PlaybackSyncResponse }>(host, 'media:select', {
    roomId,
    media: metadata,
  })
  const input = {
    roomId,
    mediaId: playback.mediaId,
    expectedRevision: playback.revision,
    serverSessionId: playback.serverSessionId,
  }
  expect(await ack(viewer, 'media:remove', input)).toMatchObject({
    ok: false,
    error: { code: 'NOT_HOST' },
  })
  expect(
    await ack(host, 'media:remove', { ...input, expectedRevision: 0 }),
  ).toMatchObject({ ok: false, error: { code: 'STALE_PLAYBACK' } })
  expect(
    await ack(host, 'media:remove', { ...input, serverSessionId: roomId }),
  ).toMatchObject({ ok: false, error: { code: 'STALE_PLAYBACK' } })
  expect(await ack(host, 'media:remove', { roomId })).toMatchObject({
    ok: false,
  })
  const broadcast = nextEvent(viewer, 'media:state')
  expect(await ack(host, 'media:remove', input)).toMatchObject({
    ok: true,
    value: {
      playback: {
        mediaId: null,
        positionSeconds: 0,
        isPlaying: false,
        revision: 2,
      },
    },
  })
  expect(await broadcast).toMatchObject({
    media: null,
    playbackRevision: 2,
    participants: currentRoom.participants.map(() => ({ status: 'waiting' })),
  })
  expect(
    await ack(host, 'media:select', {
      roomId,
      media: metadata,
      expectedMediaId: input.mediaId,
    }),
  ).toMatchObject({ ok: false, error: { code: 'STALE_PLAYBACK' } })
  expect(
    await ack(viewer, 'media:ready', {
      roomId,
      mediaId: input.mediaId,
      status: 'ready',
    }),
  ).toMatchObject({ ok: false })
  expect(
    await ack(host, 'media:select', {
      roomId,
      media: metadata,
      expectedMediaId: null,
    }),
  ).toMatchObject({ ok: true })
  expect(await ack(host, 'media:remove', input)).toMatchObject({ ok: false })
})

it('checks changed grants against every video and queue command', async () => {
  const context = await startServer()
  const viewer = await client(context, 'viewer-user')
  try {
    currentRoom.grants = ['video', 'play']
    const selected = await ack<
      FeatureAck<{ mediaState: { media: { mediaId: string } } }>
    >(viewer, 'media:select', { roomId, media: metadata })
    if (!selected.ok) throw new Error('authorized selection rejected')
    const { mediaId } = selected.value.mediaState.media
    await ack(viewer, 'media:ready', { roomId, mediaId, status: 'ready' })
    const payload = {
      roomId,
      mediaId,
      positionSeconds: 20,
      expectedRevision: 1,
    }
    expect(
      await ack(viewer, 'playback:command', { ...payload, action: 'seek' }),
    ).toMatchObject({ ok: false })
    expect(
      await ack(viewer, 'playback:command', { ...payload, action: 'play' }),
    ).toMatchObject({ ok: true, value: { positionSeconds: 0 } })
    currentRoom.grants = []
    expect(
      await ack(viewer, 'playback:command', {
        ...payload,
        action: 'pause',
        expectedRevision: 2,
      }),
    ).toMatchObject({ ok: false })
    const {
      value: { state },
    } = await ack<{ value: { state: MusicState } }>(viewer, 'music:sync', {
      roomId,
    })
    const queue = {
      roomId,
      revision: state.revision,
      serverSessionId: state.serverSessionId,
      action: { type: 'repeat', mode: 'all' },
    }
    expect(await ack(viewer, 'music:command', queue)).toMatchObject({
      ok: false,
    })
    currentRoom.grants = ['repeat']
    expect(await ack(viewer, 'music:command', queue)).toMatchObject({
      ok: true,
    })
  } finally {
    delete currentRoom.grants
  }
})
