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
  const socketsByMember = new Map<string, Set<string>>()
  // Reserve all affected rooms together so opposite room switches cannot
  // deadlock. Keep unrelated rooms independent, even on a slow RPC.
  const pending = new Map<string, Promise<void>>()
  function order(keys: string[], change: () => Promise<void>) {
    const operation = Promise.all(keys.map((k) => pending.get(k))).then(change)
    const done = operation.then(release, release)
    function release() {
      for (const k of keys) if (pending.get(k) === done) pending.delete(k)
    }
    for (const k of keys) pending.set(k, done)
    return operation
  }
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
    if (!members?.delete(socket.id)) return false
    socket.data.activeRoom = undefined
    if (!members.size) {
      socketsByMember.delete(k)
      musicStore.forget(roomId, socket.data.userId)
    }
    return !members.size
  }

  async function depart(s: RoomSocket, roomId: string) {
    const tabs = socketsByMember.get(key(roomId, s.data.userId))
    if (!tabs?.has(s.id))
      throw new RoomServiceError('MEMBERSHIP_NOT_FOUND', 'MEMBERSHIP_NOT_FOUND')
    // Keep the socket registered until the RPC succeeds so a failed leave
    // remains retryable. No other admission/departure can observe this gap.
    const room =
      tabs.size === 1
        ? await roomManagement.leave(s.data.userId, roomId)
        : await roomManagement.snapshot(roomId)
    await s.leave(roomId)
    if (forget(roomId, s)) resetPlaybackMember(roomId, s.data.userId)
    if (room.status === 'closed') {
      clearPlaybackRoom(roomId)
      musicStore.clear(roomId)
    }
    await publish(io, room, 'room:presence')
    return room
  }
  io.on('connection', (socket) => {
    const s = socket as RoomSocket
    // Resolve activeRoom only after preceding operations from this user's
    // tabs finish. Socket.IO drops adapter membership before 'disconnect'.
    const change = (target: string | undefined, job: () => Promise<void>) =>
      order(['user:' + s.data.userId], () => {
        const rooms = s.data.activeRoom ? [s.data.activeRoom] : []
        if (target && target !== s.data.activeRoom) rooms.push(target)
        return order(rooms, job)
      })
    async function enter(
      room: RoomSnapshot,
      username: string,
      event: 'room:created' | 'room:joined',
      ack: (result: RoomAck) => void,
    ) {
      const id = room.roomId
      try {
        if (s.data.activeRoom && s.data.activeRoom !== id)
          await depart(s, s.data.activeRoom)
        if (!socketsByMember.has(key(id, s.data.userId)))
          resetPlaybackMember(id, s.data.userId)
        if (s.connected) await s.join(id)
        // If the tab vanished during admission, its queued disconnect must
        // still see the new lease and apply normal reconnect grace.
        remember(id, s)
      } catch (error) {
        if (!socketsByMember.has(key(id, s.data.userId))) {
          const abandoned = await roomManagement.disconnect(s.data.userId, id)
          await publish(io, abandoned, 'room:presence')
        }
        throw error
      }
      if (!s.connected) return
      s.data.username = username
      ack({ ok: true, room })
      s.emit(event, room)
      await publish(io, room, 'room:presence')
    }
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
        if (!allowOperation(s.data.userId)) throw new Error()
        await change(q.roomId, async () => {
          if (!s.rooms.has(q.roomId)) throw new Error()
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
              if (forget(q.roomId, peer))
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
        })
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
        await change(undefined, async () => {
          if (!s.connected) return
          const room = await roomManagement.create(s.data.userId, parsed.data)
          await enter(room, parsed.data.username, 'room:created', ack)
        })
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
        await change(parsed.data.roomId, async () => {
          if (!s.connected) return
          const room = await roomManagement.join(
            s.data.userId,
            parsed.data.username,
            parsed.data.roomId,
            parsed.data.invite,
          )
          await enter(room, parsed.data.username, 'room:joined', ack)
        })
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
        await change(parsed.data.roomId, async () => {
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
        })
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
        await change(parsed.data.roomId, async () => {
          const room = await depart(s, parsed.data.roomId)
          ack({ ok: true, room })
        })
      } catch (error) {
        reportFailure(s, ack, error)
      }
    })
    let renewing = false
    const heartbeat = setInterval(async () => {
      const roomId = s.data.activeRoom
      if (!roomId || !s.rooms.has(roomId) || renewing) return
      renewing = true
      await change(roomId, async () => {
        try {
          if (!s.rooms.has(roomId)) return
          const room = await roomManagement.renew(s.data.userId, roomId)
          if (s.rooms.has(roomId)) await publish(io, room, 'room:state')
        } catch (error) {
          const failure = fail(error)
          if (
            !failure.ok &&
            s.rooms.has(roomId) &&
            ['ROOM_EXPIRED', 'MEMBERSHIP_NOT_FOUND'].includes(
              failure.error.code,
            )
          ) {
            await s.leave(roomId)
            if (forget(roomId, s)) resetPlaybackMember(roomId, s.data.userId)
            s.emit('room:error', failure.error)
          }
        } finally {
          renewing = false
        }
      })
    }, 10000)
    s.on('disconnect', async () => {
      clearInterval(heartbeat)
      await change(undefined, async () => {
        const roomId = s.data.activeRoom
        if (!roomId || !forget(roomId, s)) return
        try {
          const room = await roomManagement.disconnect(s.data.userId, roomId)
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
  })
}
