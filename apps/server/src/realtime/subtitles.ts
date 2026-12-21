import { can } from '@afterhours/contracts'
import type { PlaybackRecovery } from '../services/playback-recovery.js'
import type {
  ClientToServerEvents,
  FeatureAck,
  RoomSnapshot,
  ServerToClientEvents,
  SubtitleState,
} from '@afterhours/contracts'
import {
  subtitleReadySchema,
  subtitleSelectSchema,
} from '@afterhours/contracts'
import type { Server, Socket } from 'socket.io'
import {
  subtitleStateStore,
  type SubtitleStateStore,
} from '../services/subtitle-state.js'

type AuthData = { userId: string; subtitleOperations?: number[] }
type SubtitleSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<never, never>,
  AuthData
>
type LoadRoom = (roomId: string) => Promise<RoomSnapshot>

class SubtitleOperationError extends Error {
  constructor(readonly code: string) {
    super(code)
  }
}

function safeError(error: unknown) {
  const code =
    error instanceof SubtitleOperationError ? error.code : 'SUBTITLE_FAILED'
  const messages: Record<string, string> = {
    NOT_IN_ROOM: 'Join this room before changing subtitle settings.',
    NOT_HOST: 'Only the host can select or remove room subtitles.',
    SUBTITLE_NOT_CURRENT:
      'The subtitle track changed. Sync the room and try again.',
    RATE_LIMITED: 'Too many subtitle actions. Wait a moment and try again.',
  }
  return {
    code,
    message: messages[code] ?? 'The subtitle action could not be completed.',
  }
}

function rateLimited(socket: SubtitleSocket) {
  const now = Date.now()
  const recent = (socket.data.subtitleOperations ?? []).filter(
    (at) => now - at < 60_000,
  )
  if (recent.length >= 30) return true
  recent.push(now)
  socket.data.subtitleOperations = recent
  return false
}

async function authorize(
  socket: SubtitleSocket,
  roomId: string,
  loadRoom: LoadRoom,
) {
  if (!socket.rooms.has(roomId)) throw new SubtitleOperationError('NOT_IN_ROOM')
  const room = await loadRoom(roomId)
  if (
    !socket.rooms.has(roomId) ||
    room.status !== 'open' ||
    !room.participants.some(
      (participant) => participant.userId === socket.data.userId,
    )
  )
    throw new SubtitleOperationError('NOT_IN_ROOM')
  return room
}

function respond(
  socket: SubtitleSocket,
  acknowledge: (result: FeatureAck<SubtitleState>) => void,
  error: unknown,
) {
  const failure = safeError(error)
  acknowledge({ ok: false, error: failure })
  socket.emit('room:error', failure)
}

export function registerSubtitleEvents(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  loadRoom: LoadRoom,
  store: SubtitleStateStore = subtitleStateStore,
  recovery?: PlaybackRecovery,
) {
  const transact = (id: string, userId: string, fn: () => Promise<void>) =>
    recovery ? recovery.run(id, userId, fn) : fn()
  io.on('connection', (rawSocket) => {
    const socket = rawSocket as SubtitleSocket
    socket.on('subtitle:select', async (input, acknowledge) => {
      const ack = typeof acknowledge === 'function' ? acknowledge : () => {}
      if (rateLimited(socket))
        return respond(socket, ack, new SubtitleOperationError('RATE_LIMITED'))
      const parsed = subtitleSelectSchema.safeParse(input)
      if (!parsed.success)
        return respond(
          socket,
          ack,
          new SubtitleOperationError('SUBTITLE_NOT_CURRENT'),
        )
      try {
        await transact(parsed.data.roomId, socket.data.userId, async () => {
          const room = await authorize(socket, parsed.data.roomId, loadRoom)
          const right = 'subtitles'
          if (!can(room, socket.data.userId, right))
            throw new SubtitleOperationError('NOT_HOST')
          const state = store.select(
            room,
            parsed.data.mediaId,
            parsed.data.subtitle,
          )
          if (!state) throw new SubtitleOperationError('SUBTITLE_NOT_CURRENT')
          await recovery?.save(
            room.roomId,
            socket.data.userId,
            room.hostUserId === socket.data.userId,
            room.version,
            right,
          )
          io.to(room.roomId).emit('subtitle:state', state)
          ack({ ok: true, value: state })
        })
      } catch (error) {
        respond(socket, ack, error)
      }
    })

    socket.on('subtitle:ready', async (input, acknowledge) => {
      const ack = typeof acknowledge === 'function' ? acknowledge : () => {}
      if (rateLimited(socket))
        return respond(socket, ack, new SubtitleOperationError('RATE_LIMITED'))
      const parsed = subtitleReadySchema.safeParse(input)
      if (!parsed.success)
        return respond(
          socket,
          ack,
          new SubtitleOperationError('SUBTITLE_NOT_CURRENT'),
        )
      try {
        await transact(parsed.data.roomId, socket.data.userId, async () => {
          const room = await authorize(socket, parsed.data.roomId, loadRoom)
          const state = store.setReadiness(
            room,
            socket.data.userId,
            parsed.data.subtitleId,
            parsed.data.revision,
            parsed.data.status,
          )
          if (!state) throw new SubtitleOperationError('SUBTITLE_NOT_CURRENT')
          io.to(room.roomId).emit('subtitle:state', state)
          ack({ ok: true, value: state })
        })
      } catch (error) {
        respond(socket, ack, error)
      }
    })
  })
}

export function resetSubtitleMedia(roomId: string, mediaId: string | null) {
  return subtitleStateStore.setMedia(roomId, mediaId)
}

export function clearSubtitleRoom(roomId: string) {
  subtitleStateStore.removeRoom(roomId)
}

export function resetSubtitleReadiness(roomId: string, userId: string) {
  subtitleStateStore.clearReadiness(roomId, userId)
}
