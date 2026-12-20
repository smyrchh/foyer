// Local HTTP boundary double. This does NOT exercise PostgreSQL, RLS or JWT verification.
import express from 'express'
import { randomUUID } from 'node:crypto'
import type { RoomSnapshot } from '@afterhours/contracts'

const app = express()
app.use(express.json())
app.use((_req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', 'http://127.0.0.1:4173')
  res.setHeader(
    'Access-Control-Allow-Headers',
    'authorization, apikey, content-type, x-client-info, x-supabase-api-version',
  )
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  next()
})
app.options('*', (_req, res) => {
  res.sendStatus(204)
})
const users = new Map<
  string,
  { id: string; aud: string; role: string; is_anonymous: boolean }
>()
const snapshots = new Map<string, { version: number; snapshot: unknown }>()
const rooms = new Map<string, RoomSnapshot>()
app.get('/health', (_req, res) => {
  res.json({ fixture: true })
})
app.post('/test/expire', (req, res) => {
  const room = rooms.get(req.body.roomId)
  if (!room) return void res.sendStatus(404)
  room.status = 'expired'
  res.sendStatus(204)
})
app.post('/auth/v1/signup', (_req, res) => {
  const user = {
    id: randomUUID(),
    aud: 'authenticated',
    role: 'authenticated',
    is_anonymous: true,
  }
  const token = randomUUID()
  users.set(token, user)
  res.json({
    user,
    access_token: token,
    refresh_token: randomUUID(),
    token_type: 'bearer',
    expires_in: 3600,
  })
})
app.get('/auth/v1/user', (req, res) => {
  const user = users.get(
    req.headers.authorization?.replace('Bearer ', '') ?? '',
  )
  if (!user) {
    res.status(401).json({ message: 'Invalid token' })
    return
  }
  res.json(user)
})
app.post('/rest/v1/rpc/:operation', (req, res) => {
  if (req.headers.apikey !== 'local-e2e-secret') {
    res.sendStatus(403)
    return
  }
  const {
    p_user_id: userId,
    p_username: username,
    p_room_id: roomId,
  } = req.body
  const fail = (message: string) => {
    res.status(400).json({ code: 'P0002', message })
  }
  const operation = req.params.operation
  if (operation === 'create_room') {
    const room: RoomSnapshot = {
      roomId: randomUUID(),
      hostUserId: userId,
      status: 'open',
      maxParticipants: 3,
      participants: [{ userId, username, isHost: true, online: true }],
    }
    rooms.set(room.roomId, room)
    res.json(room)
    return
  }
  const room = rooms.get(roomId)
  if (!room) {
    fail('ROOM_NOT_FOUND')
    return
  }
  if (room.status === 'expired' && operation !== 'get_room_snapshot') {
    fail('ROOM_EXPIRED')
    return
  }
  const member = room.participants.find((p) => p.userId === userId)
  if (operation === 'load_playback_snapshot') {
    if (!member) {
      fail('NOT_IN_ROOM')
      return
    }
    res.json(snapshots.get(roomId) ?? null)
    return
  }
  if (operation === 'save_playback_snapshot') {
    const previous = snapshots.get(roomId)
    if ((previous?.version ?? 0) !== req.body.p_version) {
      fail('STALE_SNAPSHOT')
      return
    }
    const version = req.body.p_version + 1
    snapshots.set(roomId, { version, snapshot: req.body.p_snapshot })
    res.json(version)
    return
  }
  switch (operation) {
    case 'join_room':
      if (room.status !== 'open') {
        fail('ROOM_CLOSED')
        return
      }
      if (!member && room.participants.length >= 3) {
        fail('ROOM_FULL')
        return
      }
      if (member) {
        member.online = true
        member.username = username
      } else
        room.participants.push({
          userId,
          username,
          isHost: false,
          online: true,
        })
      break
    case 'leave_room':
      room.participants = room.participants.filter((p) => p.userId !== userId)
      if (!room.participants.length) room.status = 'closed'
      else if (room.hostUserId === userId) {
        room.hostUserId = room.participants[0].userId
        room.participants.forEach((p) => {
          p.isHost = p.userId === room.hostUserId
        })
      }
      break
    case 'renew_membership':
      if (!member) {
        fail('MEMBERSHIP_NOT_FOUND')
        return
      }
      member.online = true
      break
    case 'disconnect_member':
      if (member) member.online = false
      break
    case 'get_room_snapshot':
      break
    default:
      res.sendStatus(404)
      return
  }
  res.json(room)
})
app.listen(54329, '127.0.0.1')
