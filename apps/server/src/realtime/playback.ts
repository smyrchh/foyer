import { can, bufferReportSchema } from '@afterhours/contracts'
import { operationLimit } from './rate-limit.js'
import type { PlaybackRecovery } from '../services/playback-recovery.js'
import type {
  ClientToServerEvents,
  FeatureAck,
  PlaybackSyncResponse,
  RoomSnapshot,
  ServerToClientEvents,
} from '@afterhours/contracts'
import {
  mediaReadySchema,
  mediaRemoveSchema,
  mediaSelectSchema,
  playbackCommandSchema,
  playbackSyncSchema,
} from '@afterhours/contracts'
import type { Server, Socket } from 'socket.io'
import {
  PlaybackOperationError,
  PlaybackStateStore,
} from '../services/playback-state.js'
import { subtitleStateStore } from '../services/subtitle-state.js'
import {
  clearSubtitleRoom,
  resetSubtitleMedia,
  resetSubtitleReadiness,
} from './subtitles.js'

type AuthData = { userId: string; username?: string; activeRoom?: string }
type PlaybackSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<never, never>,
  AuthData
>
type LoadRoom = (roomId: string) => Promise<RoomSnapshot>
const allowOperation = operationLimit(60)
export const playbackStateStore = new PlaybackStateStore()

function publicError(error: unknown) {
  const code =
    error instanceof PlaybackOperationError ? error.code : 'PLAYBACK_FAILED'
  const messages: Record<string, string> = {
    MEDIA_NOT_SELECTED: 'The host needs to select a video first.',
    HOST_NOT_READY: 'The host video is not ready yet.',
    NOT_HOST: 'Room settings restrict this playback control.',
    NOT_IN_ROOM: 'Join this room before changing playback.',
    MEDIA_NOT_CURRENT:
      'The selected video has changed. Choose the current video.',
    STALE_PLAYBACK:
      'Room playback changed. Sync the latest state and try again.',
    RATE_LIMITED: 'Too many media actions. Wait a moment and try again.',
    INVALID_MEDIA:
      'Choose a supported MP4, WebM or MKV video with readable metadata.',
    INVALID_COMMAND:
      'The playback command is invalid. Sync the room and try again.',
    INVALID_SYNC:
      'Could not synchronize playback. Rejoin the room and try again.',
  }
  return {
    code,
    message: messages[code] ?? 'The playback request could not be completed.',
  }
}

function isInRoom(socket: PlaybackSocket, roomId: string) {
  return socket.rooms.has(roomId)
}

async function authorizedRoom(
  socket: PlaybackSocket,
  roomId: string,
  loadRoom: LoadRoom,
) {
  if (!isInRoom(socket, roomId)) throw new PlaybackOperationError('NOT_IN_ROOM')
  const room = await loadRoom(roomId)
  if (
    !isInRoom(socket, roomId) ||
    room.status !== 'open' ||
    !room.participants.some(
      (participant) => participant.userId === socket.data.userId,
    )
  )
    throw new PlaybackOperationError('NOT_IN_ROOM')
  return room
}

function report<T>(
  socket: PlaybackSocket,
  acknowledge: (result: FeatureAck<T>) => void,
  error: unknown,
) {
  const publicFailure = publicError(error)
  const result: FeatureAck<T> = { ok: false, error: publicFailure }
  acknowledge(result)
  socket.emit('room:error', publicFailure)
}

export function registerPlaybackEvents(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  loadRoom: LoadRoom,
  store = playbackStateStore,
  recovery?: PlaybackRecovery,
) {
  const transact = (id: string, userId: string, fn: () => Promise<void>) =>
    recovery ? recovery.run(id, userId, fn) : fn()
  io.on('connection', (rawSocket) => {
    const socket = rawSocket as PlaybackSocket
    socket.on('media:select', (input, ack) =>
      changeMedia(mediaSelectSchema.safeParse(input), ack),
    )
    socket.on('media:remove', (input, ack) =>
      changeMedia(mediaRemoveSchema.safeParse(input), ack),
    )

    async function changeMedia(
      parsed: ReturnType<
        typeof mediaSelectSchema.safeParse | typeof mediaRemoveSchema.safeParse
      >,
      acknowledge: Parameters<ClientToServerEvents['media:select']>[1],
    ) {
      const ack = typeof acknowledge === 'function' ? acknowledge : () => {}
      if (!allowOperation(socket.data.userId))
        return report(socket, ack, new PlaybackOperationError('RATE_LIMITED'))
      if (!parsed.success)
        return report(socket, ack, new PlaybackOperationError('INVALID_MEDIA'))
      try {
        await transact(parsed.data.roomId, socket.data.userId, async () => {
          const room = await authorizedRoom(
            socket,
            parsed.data.roomId,
            loadRoom,
          )
          const right = 'media' in parsed.data ? 'video' : 'removeVideo'
          if (!can(room, socket.data.userId, right))
            throw new PlaybackOperationError('NOT_HOST')
          const change = parsed.data
          if ('media' in change) {
            if (
              change.expectedMediaId !== undefined &&
              store.playback(room.roomId).mediaId !== change.expectedMediaId
            )
              throw new PlaybackOperationError('STALE_PLAYBACK')
            store.selectMedia(room.roomId, change.media, socket.data.userId)
          } else {
            store.removeMedia(change)
          }
          const playback = store.playback(room.roomId)
          const mediaState = store.snapshot(room)
          resetSubtitleMedia(
            parsed.data.roomId,
            mediaState.media?.mediaId ?? null,
          )
          const subtitleState = subtitleStateStore.snapshot(room)
          await recovery?.save(
            room.roomId,
            socket.data.userId,
            room.hostUserId === socket.data.userId,
            room.version,
            right,
          )
          io.to(parsed.data.roomId).emit('media:state', mediaState)
          io.to(parsed.data.roomId).emit('playback:state', playback)
          io.to(parsed.data.roomId).emit('subtitle:state', subtitleState)
          ack({ ok: true, value: { mediaState, playback } })
        })
      } catch (error) {
        report(socket, ack, error)
      }
    }

    socket.on('media:ready', async (input, acknowledge) => {
      const ack = typeof acknowledge === 'function' ? acknowledge : () => {}
      if (!allowOperation(socket.data.userId))
        return report(socket, ack, new PlaybackOperationError('RATE_LIMITED'))
      const parsed = mediaReadySchema.safeParse(input)
      if (!parsed.success)
        return report(socket, ack, new PlaybackOperationError('INVALID_MEDIA'))
      try {
        await transact(parsed.data.roomId, socket.data.userId, async () => {
          const room = await authorizedRoom(
            socket,
            parsed.data.roomId,
            loadRoom,
          )
          if (
            !store.setReadiness(
              parsed.data.roomId,
              socket.data.userId,
              parsed.data.mediaId,
              parsed.data.status,
            )
          )
            throw new PlaybackOperationError('MEDIA_NOT_CURRENT')
          const mediaState = store.snapshot(room)
          if (parsed.data.status === 'waiting') {
            resetSubtitleReadiness(room.roomId, socket.data.userId)
            io.to(room.roomId).emit(
              'subtitle:state',
              subtitleStateStore.snapshot(room),
            )
          }
          const readiness = mediaState.participants.find(
            (participant) => participant.userId === socket.data.userId,
          )
          if (readiness) {
            io.to(parsed.data.roomId).emit('media:participant-ready', {
              roomId: parsed.data.roomId,
              ...readiness,
            })
          }
          io.to(parsed.data.roomId).emit('media:state', mediaState)
          ack({ ok: true, value: mediaState })
        })
      } catch (error) {
        report(socket, ack, error)
      }
    })

    socket.on('playback:buffer', async (raw) => {
      const data = bufferReportSchema.safeParse(raw).data
      if (!data || !allowOperation(socket.data.userId)) return
      try {
        await transact(data.roomId, socket.data.userId, async () => {
          const room = await authorizedRoom(socket, data.roomId, loadRoom)
          const p = store.playback(room.roomId)
          if (
            p.revision !== data.revision ||
            p.mediaId !== data.mediaId ||
            p.serverSessionId !== data.serverSessionId
          )
            return
          const next = store.buffering(room, {
            user: socket.data.userId,
            waiting: data.waiting,
          })
          if (!next) return
          await recovery?.save(
            room.roomId,
            socket.data.userId,
            false,
            room.version,
            'buffer',
          )
          io.to(room.roomId).emit('playback:state', next)
        })
      } catch (e) {
        socket.emit('room:error', publicError(e))
      }
    })
    socket.on('playback:command', async (input, acknowledge) => {
      const ack = typeof acknowledge === 'function' ? acknowledge : () => {}
      if (!allowOperation(socket.data.userId))
        return report(socket, ack, new PlaybackOperationError('RATE_LIMITED'))
      const parsed = playbackCommandSchema.safeParse(input)
      if (!parsed.success)
        return report(
          socket,
          ack,
          new PlaybackOperationError('INVALID_COMMAND'),
        )
      try {
        await transact(parsed.data.roomId, socket.data.userId, async () => {
          const room = await authorizedRoom(
            socket,
            parsed.data.roomId,
            loadRoom,
          )
          const right = parsed.data.action === 'seek' ? 'seek' : 'play'
          if (!can(room, socket.data.userId, right))
            throw new PlaybackOperationError('NOT_HOST')
          const state = store.command(
            parsed.data,
            socket.data.userId,
            can(room, socket.data.userId, 'seek'),
          )
          await recovery?.save(
            room.roomId,
            socket.data.userId,
            room.hostUserId === socket.data.userId,
            room.version,
            right,
          )
          io.to(parsed.data.roomId).emit('playback:state', state)
          ack({ ok: true, value: state })
        })
      } catch (error) {
        report(socket, ack, error)
      }
    })

    socket.on('playback:sync', async (input) => {
      const serverReceivedAt = Date.now()
      if (!allowOperation(socket.data.userId)) {
        socket.emit(
          'room:error',
          publicError(new PlaybackOperationError('RATE_LIMITED')),
        )
        return
      }
      const parsed = playbackSyncSchema.safeParse(input)
      if (!parsed.success) {
        socket.emit(
          'room:error',
          publicError(new PlaybackOperationError('INVALID_SYNC')),
        )
        return
      }
      try {
        await transact(parsed.data.roomId, socket.data.userId, async () => {
          const room = await authorizedRoom(
            socket,
            parsed.data.roomId,
            loadRoom,
          )
          const resumed = store.buffering(room)
          if (resumed) {
            await recovery?.save(
              room.roomId,
              socket.data.userId,
              false,
              room.version,
              'buffer',
            )
            io.to(room.roomId).emit('playback:state', resumed)
          }
          if (recovery && store.checkpointPosition(parsed.data.roomId)) {
            await recovery.save(parsed.data.roomId, socket.data.userId, false)
            const checkpoint = store.playback(parsed.data.roomId)
            if (!checkpoint.isPlaying)
              io.to(room.roomId).emit('playback:state', checkpoint)
          }
          const serverTime = Date.now()
          const response: PlaybackSyncResponse = {
            roomId: parsed.data.roomId,
            clientSentAt: parsed.data.clientSentAt,
            serverTime,
            serverReceivedAt,
            mediaState: store.snapshot(room),
            playback: store.playback(parsed.data.roomId),
            subtitleState: subtitleStateStore.snapshot(room),
          }
          socket.emit('playback:sync-response', response)
        })
      } catch (error) {
        socket.emit('room:error', publicError(error))
      }
    })

    socket.on('disconnect', () => {
      const roomId = socket.data.activeRoom
      if (!roomId) return
      // A disconnect must not publish a tentative selection that may
      // still roll back, or clear readiness after a newer socket rejoins.
      const clear = async () => {
        const sockets = await io.in(roomId).fetchSockets()
        if (sockets.some((item) => item.data.userId === socket.data.userId))
          return
        store.clearReadiness(roomId, socket.data.userId)
        resetSubtitleReadiness(roomId, socket.data.userId)
        if (!sockets.length) return
        const room = await loadRoom(roomId)
        if (room.status !== 'open') return
        io.to(roomId).emit('media:state', store.snapshot(room))
        io.to(roomId).emit('subtitle:state', subtitleStateStore.snapshot(room))
      }
      void (recovery ? recovery.serialized(roomId, clear) : clear()).catch(
        () => {
          // The next authorized sync also carries participant readiness.
        },
      )
    })
  })
}

export function resetPlaybackMember(roomId: string, userId: string) {
  playbackStateStore.clearReadiness(roomId, userId)
  resetSubtitleReadiness(roomId, userId)
}

export function clearPlaybackRoom(roomId: string) {
  playbackStateStore.removeRoom(roomId)
  clearSubtitleRoom(roomId)
}
