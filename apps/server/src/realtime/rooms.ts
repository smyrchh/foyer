import { operationLimit } from './rate-limit.js'
import type {
  ClientToServerEvents,
  RoomAck,
  RoomSnapshot,
  ServerToClientEvents,
} from '@foyer/contracts'
import {
  roomCreateSchema,
  membersSchema,
  settingsSchema,
  usernameSchema,
  roomIdSchema,
  roomJoinSchema,
  roomLeaveSchema,
  roomSyncSchema,
} from '@foyer/contracts'
import type { Server, Socket } from 'socket.io'
import {
  RoomServiceError,
  roomManagement,
} from '../services/room-management.js'
import { musicStore } from '../services/music-state.js'
import { clearPlaybackRoom, resetPlaybackMember } from './playback.js'

type AuthData = {
  userId: string
  username?: string
  activeRoom?: string
  rateLimitIp?: string
}
type RoomSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<never, never>,
  AuthData
>
const socketsByMember = new Map<string, Set<string>>()
const allowOperation = operationLimit(30)
const allowRoomCreateByIp = operationLimit(30)
const allowRoomJoinByIp = operationLimit(90)
const allowInvalidRoomRequestByIp = operationLimit(10)
const key = (roomId: string, userId: string) => `${roomId}:${userId}`
const rateLimited = (): RoomAck => ({
  ok: false,
  error: {
    code: 'RATE_LIMITED',
    message: 'Too many room actions. Wait a moment and try again.',
  },
})
function remember(roomId: string, socket: RoomSocket) {
  const k = key(roomId, socket.data.userId)
  const members = socketsByMember.get(k) ?? new Set<string>()
  members.add(socket.id)
  socketsByMember.set(k, members)
  socket.data.activeRoom = roomId
}
function forget(roomId: string, socket: RoomSocket) {
  const k = key(roomId, socket.data.userId)
  const members = socketsByMember.get(k)
  members?.delete(socket.id)
  if (!members?.size) {
    socketsByMember.delete(k)
    musicStore.forget(roomId, socket.data.userId)
  }
  return !members?.size
}
function fail(error: unknown): RoomAck {
  if (error instanceof RoomServiceError) {
    const allowed = [
      'INVITE_REQUIRED',
      'ROOM_NOT_FOUND',
      'ROOM_EXPIRED',
      'ROOM_CLOSED',
      'ROOM_FULL',
      'INVALID_USERNAME',
      'MEMBERSHIP_NOT_FOUND',
    ]
    const code =
      allowed.find((item) => error.message.includes(item)) ?? error.code
    const messages: Record<string, string> = {
      INVITE_REQUIRED: 'Ask a member for a current invitation link.',
      ROOM_NOT_FOUND: 'That room could not be found.',
      ROOM_EXPIRED: 'That room has expired.',
      ROOM_CLOSED: 'That room is closed.',
      ROOM_FULL: 'That room is full.',
      INVALID_USERNAME: 'Enter a name between 1 and 32 characters.',
      MEMBERSHIP_NOT_FOUND: 'Your room membership has expired. Please rejoin.',
    }
    return {
      ok: false,
      error: {
        code,
        message: messages[code] ?? 'The room request could not be completed.',
      },
    }
  }
  return {
    ok: false,
    error: {
      code: 'ROOM_OPERATION_FAILED',
      message: 'The room request could not be completed.',
    },
  }
}
function reportFailure(
  socket: RoomSocket,
  acknowledge: (result: RoomAck) => void,
  error: unknown,
) {
  const result = fail(error)
  acknowledge(result)
  if (!result.ok) socket.emit('room:error', result.error)
}
async function publish(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  room: RoomSnapshot,
  event: 'room:created' | 'room:joined' | 'room:state' | 'room:presence',
) {
  if (
    room.persistent &&
    !room.participants.some((p) => p.online) &&
    !io.sockets.adapter.rooms.get(room.roomId)?.size
  ) {
    clearPlaybackRoom(room.roomId)
    musicStore.clear(room.roomId)
  }
  io.to(room.roomId).emit(event, room)
}

export function registerRoomEvents(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
) {
  async function leavePreviousRoom(s: RoomSocket, roomId: string) {
    if (s.data.activeRoom && s.data.activeRoom !== roomId) {
      const previous = s.data.activeRoom
      await s.leave(previous)
      if (forget(previous, s)) {
        const oldRoom = await roomManagement.leave(s.data.userId, previous)
        if (oldRoom.status === 'closed') {
          clearPlaybackRoom(previous)
          musicStore.clear(previous)
        }
        if (oldRoom) await publish(io, oldRoom, 'room:presence')
      }
    }
  }
  io.on('connection', (socket) => {
    const s = socket as RoomSocket
    s.on('profile', async (name, ack) => {
      if (typeof ack !== 'function') return
      const parsed = usernameSchema.nullable().safeParse(name)
      try {
        if (!allowOperation(s.data.userId) || !parsed.success) throw new Error()
        ack({
          ok: true,
          value: await roomManagement.profile(s.data.userId, parsed.data),
        })
      } catch {
        ack({
          ok: false,
          error: {
            code: 'PROFILE',
            message: 'Could not load your profile. Reconnect and try again.',
          },
        })
      }
    })
    s.on('room:settings', async (input, ack) => {
      if (typeof ack !== 'function') return
      try {
        const q = settingsSchema.parse(input)
        if (!allowOperation(s.data.userId) || !s.rooms.has(q.roomId))
          throw new Error()
        const result = await roomManagement.manage(s.data.userId, q.roomId, q)
        if (q.action === 'members')
          return ack({
            ok: true,
            value: { members: membersSchema.parse(result) },
          })
        if (q.action === 'invite') {
          const token = roomIdSchema.safeParse(
            (result as { invite?: unknown })?.invite,
          ).data
          return ack({ ok: true, value: { invite: token } })
        }
        const evict =
          q.action === 'delete' ||
          q.action === 'quit' ||
          q.action === 'removeMember'
        if (evict) {
          for (const raw of io.sockets.sockets.values()) {
            const peer = raw as RoomSocket
            if (
              !peer.rooms.has(q.roomId) ||
              (q.action !== 'delete' &&
                peer.data.userId !==
                  (q.action === 'removeMember' ? q.target : s.data.userId))
            )
              continue
            await peer.leave(q.roomId)
            forget(q.roomId, peer)
            peer.data.activeRoom = undefined
            resetPlaybackMember(q.roomId, peer.data.userId)
            peer.emit('room:error', {
              code: 'MEMBERSHIP_NOT_FOUND',
              message:
                q.action === 'delete'
                  ? 'Room deleted.'
                  : 'Room membership ended.',
            })
          }
        }
        if (q.action === 'delete') {
          clearPlaybackRoom(q.roomId)
          musicStore.clear(q.roomId)
        } else
          await publish(
            io,
            await roomManagement.snapshot(q.roomId),
            'room:state',
          )
        ack({ ok: true, value: {} })
      } catch {
        ack({
          ok: false,
          error: {
            code: 'SETTINGS',
            message:
              'Room access or settings changed. Check your permissions and try again.',
          },
        })
      }
    })
    s.on('room:create', async (input, ack) => {
      if (typeof ack !== 'function') return
      const ip = String(s.data.rateLimitIp ?? 'peer:unknown')
      if (!allowOperation(s.data.userId) || !allowRoomCreateByIp(ip))
        return ack(rateLimited())
      const parsed = roomCreateSchema.safeParse(input)
      if (!parsed.success) {
        if (!allowInvalidRoomRequestByIp(ip)) return ack(rateLimited())
        return ack(
          fail(new RoomServiceError('INVALID_USERNAME', 'INVALID_USERNAME')),
        )
      }
      try {
        const room = await roomManagement.create(s.data.userId, parsed.data)
        if (!s.connected) return
        await leavePreviousRoom(s, room.roomId)
        if (!s.connected) return
        await s.join(room.roomId)
        remember(room.roomId, s)
        s.data.username = parsed.data.username
        ack({ ok: true, room })
        s.emit('room:created', room)
        await publish(io, room, 'room:presence')
      } catch (error) {
        reportFailure(s, ack, error)
      }
    })
    s.on('room:join', async (input, ack) => {
      if (typeof ack !== 'function') return
      const ip = String(s.data.rateLimitIp ?? 'peer:unknown')
      if (!allowOperation(s.data.userId) || !allowRoomJoinByIp(ip))
        return ack(rateLimited())
      const parsed = roomJoinSchema.safeParse(input)
      if (!parsed.success) {
        if (!allowInvalidRoomRequestByIp(ip)) return ack(rateLimited())
        return ack(
          fail(
            new RoomServiceError(
              parsed.error.issues.some((i) => i.path[0] === 'roomId')
                ? 'ROOM_NOT_FOUND'
                : 'INVALID_USERNAME',
              parsed.error.issues.some((i) => i.path[0] === 'roomId')
                ? 'ROOM_NOT_FOUND'
                : 'INVALID_USERNAME',
            ),
          ),
        )
      }
      try {
        const room = await roomManagement.join(
          s.data.userId,
          parsed.data.username,
          parsed.data.roomId,
          parsed.data.invite,
        )
        if (!s.connected) return
        await leavePreviousRoom(s, room.roomId)
        if (!s.connected) return
        if (!socketsByMember.get(key(room.roomId, s.data.userId))?.size) {
          // A refreshed or reconnected browser has no retained File handle.
          resetPlaybackMember(room.roomId, s.data.userId)
        }
        await s.join(room.roomId)
        remember(room.roomId, s)
        s.data.username = parsed.data.username
        ack({ ok: true, room })
        s.emit('room:joined', room)
        await publish(io, room, 'room:presence')
      } catch (error) {
        reportFailure(s, ack, error)
      }
    })
    s.on('room:sync', async (input, ack) => {
      if (typeof ack !== 'function') return
      if (!allowOperation(s.data.userId))
        return ack({
          ok: false,
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many room actions. Wait a moment and try again.',
          },
        })
      const parsed = roomSyncSchema.safeParse(input)
      if (!parsed.success)
        return ack(
          fail(new RoomServiceError('ROOM_NOT_FOUND', 'ROOM_NOT_FOUND')),
        )
      try {
        if (!s.rooms.has(parsed.data.roomId))
          throw new RoomServiceError(
            'MEMBERSHIP_NOT_FOUND',
            'MEMBERSHIP_NOT_FOUND',
          )
        const room = await roomManagement.renew(
          s.data.userId,
          parsed.data.roomId,
        )
        ack({ ok: true, room })
        s.emit('room:state', room)
      } catch (error) {
        reportFailure(s, ack, error)
      }
    })
    s.on('room:leave', async (input, ack) => {
      if (typeof ack !== 'function') return
      if (!allowOperation(s.data.userId))
        return ack({
          ok: false,
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many room actions. Wait a moment and try again.',
          },
        })
      const parsed = roomLeaveSchema.safeParse(input)
      if (!parsed.success)
        return ack(
          fail(new RoomServiceError('ROOM_NOT_FOUND', 'ROOM_NOT_FOUND')),
        )
      try {
        if (!s.rooms.has(parsed.data.roomId))
          throw new RoomServiceError(
            'MEMBERSHIP_NOT_FOUND',
            'MEMBERSHIP_NOT_FOUND',
          )
        const lastSocket =
          socketsByMember.get(key(parsed.data.roomId, s.data.userId))?.size ===
          1
        const room = lastSocket
          ? await roomManagement.leave(s.data.userId, parsed.data.roomId)
          : await roomManagement.snapshot(parsed.data.roomId)
        await s.leave(parsed.data.roomId)
        if (forget(parsed.data.roomId, s))
          resetPlaybackMember(parsed.data.roomId, s.data.userId)
        if (room?.status === 'closed') {
          clearPlaybackRoom(parsed.data.roomId)
          musicStore.clear(parsed.data.roomId)
        }
        s.data.activeRoom = undefined
        ack({
          ok: true,
          room:
            room ??
            ({
              roomId: parsed.data.roomId,
              hostUserId: '',
              participants: [],
              maxParticipants: 3,
              status: 'closed',
            } as RoomSnapshot),
        })
        if (room) await publish(io, room, 'room:presence')
      } catch (error) {
        reportFailure(s, ack, error)
      }
    })
    let renewing = false
    const heartbeat = setInterval(async () => {
      const roomId = s.data.activeRoom
      if (!roomId || !s.rooms.has(roomId) || renewing) return
      try {
        renewing = true
        const room = await roomManagement.renew(s.data.userId, roomId)
        if (s.rooms.has(roomId)) await publish(io, room, 'room:state')
      } catch (error) {
        const failure = fail(error)
        if (
          !failure.ok &&
          s.rooms.has(roomId) &&
          ['ROOM_EXPIRED', 'MEMBERSHIP_NOT_FOUND'].includes(failure.error.code)
        ) {
          await s.leave(roomId)
          if (forget(roomId, s)) resetPlaybackMember(roomId, s.data.userId)
          s.data.activeRoom = undefined
          s.emit('room:error', failure.error)
        }
      } finally {
        renewing = false
      }
    }, 10000)
    s.on('disconnect', async () => {
      clearInterval(heartbeat)
      const roomId = s.data.activeRoom
      if (!roomId || !forget(roomId, s)) return
      try {
        const room = await roomManagement.disconnect(s.data.userId, roomId)
        if (socketsByMember.has(key(roomId, s.data.userId))) return
        if (room.status === 'closed') {
          clearPlaybackRoom(roomId)
          musicStore.clear(roomId)
        }
        await publish(io, room, 'room:presence')
      } catch {
        /* Lease expiry is the cleanup fallback. */
      }
    })
  })
}
