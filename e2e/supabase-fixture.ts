// Local HTTP boundary double. This does NOT exercise PostgreSQL, RLS or JWT verification.
import express from 'express'
import { randomUUID } from 'node:crypto'
import {
  can,
  legacy,
  type RoomSnapshot,
  type MusicState,
  type PlaybackState,
} from '@afterhours/contracts'

const app = express()
app.use(express.json({ limit: '1mb' }))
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
const profiles = new Map<string, string>()
const visits = new Map<string, Map<string, boolean>>()
const invites = new Map<string, string>()
const music = new Map<string, MusicState>()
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
  const { p_user_id: userId, p_username, p_room_id: roomId } = req.body
  const fail = (message: string) => {
    res.status(400).json({ code: 'P0002', message })
  }
  const q = req.body.p_input ?? {}
  const username = q.username ?? p_username
  const operation =
    req.params.operation === 'visit_room'
      ? roomId
        ? 'join_room'
        : 'create_room'
      : req.params.operation === 'save_room_command'
        ? 'save_playback_snapshot'
        : req.params.operation
  if (!visits.has(userId)) visits.set(userId, new Map())
  const mine = visits.get(userId)!
  if (operation === 'my_profile') {
    if (username) profiles.set(userId, username)
    const now = new Date().toISOString()
    res.json({
      username: profiles.get(userId) ?? null,
      rooms: Array.from(mine)
        .reverse()
        .flatMap(([roomId, saved]) => {
          const r = rooms.get(roomId)
          return r?.status === 'open'
            ? [
                {
                  roomId,
                  name: r.name,
                  saved,
                  persistent: r.persistent,
                  visited: now,
                  activity: now,
                },
              ]
            : []
        }),
    })
    return
  }
  if (operation === 'create_room') {
    const room: RoomSnapshot = {
      roomId: randomUUID(),
      name: q.name ?? 'Afterhours',
      grants: q.grants ?? legacy,
      version: 0,
      policy: 'together',
      persistent: !!q.persistent,
      locked: !!q.persistent || !(q.grants ?? legacy).includes('invite'),
      ownerId: q.persistent ? userId : undefined,
      hostUserId: userId,
      status: 'open',
      maxParticipants: 3,
      participants: [{ userId, username, isHost: true, online: true }],
    }
    rooms.set(room.roomId, room)
    if (room.locked) invites.set(room.roomId, randomUUID())
    profiles.set(userId, username)
    mine.set(room.roomId, !!room.persistent)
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
  if (operation === 'manage_room') {
    if (!member || (q.action !== 'loadMusic' && q.version !== room.version))
      return fail('STALE_SETTINGS')
    const owner = (room.ownerId ?? room.hostUserId) === userId
    if (q.action === 'members' && (owner || can(room, userId, 'manage')))
      return void res.json(
        Array.from(visits).flatMap(([id, rooms]) =>
          rooms.has(roomId) ? [{ userId: id, username: profiles.get(id) }] : [],
        ),
      )
    if (q.action === 'loadMusic')
      return void res.json(music.get(roomId) ?? null)
    if (q.action === 'music') music.set(roomId, q.state)
    else if (q.action === 'file')
      room.files = [q.file, ...(room.files ?? [])].slice(0, 20)
    else if (q.action === 'invite' && can(room, userId, 'invite'))
      return void res.json({ invite: invites.get(roomId) })
    else if (['save', 'unsave'].includes(q.action))
      mine.set(roomId, q.action === 'save')
    else if (
      q.action === 'update' &&
      (owner || (!q.grants && can(room, userId, 'settings')))
    ) {
      Object.assign(room, {
        name: q.name,
        policy: q.policy,
        grants: q.grants ?? room.grants,
        version: room.version! + 1,
      })
      if (!room.grants?.includes('invite')) {
        room.locked = true
        invites.set(roomId, randomUUID())
      }
    } else if (q.action === 'rotate' && owner) {
      invites.set(roomId, randomUUID())
      room.locked = true
      room.version!++
    } else if (q.action === 'delete' && owner) rooms.delete(roomId)
    else if (q.action === 'transfer' && owner) {
      room.ownerId = q.target
      room.version!++
    } else if (q.action === 'clearHistory' && owner) {
      room.history = []
      room.files = []
      room.version!++
    } else if (
      (q.action === 'quit' && room.ownerId !== userId) ||
      (q.action === 'removeMember' &&
        can(room, userId, 'manage') &&
        q.target !== room.ownerId)
    ) {
      const target = q.target ?? userId
      visits.get(target)?.delete(roomId)
      room.participants = room.participants.filter((p) => p.userId !== target)
      if (q.target) {
        invites.set(roomId, randomUUID())
        room.locked = true
        room.version!++
      }
    } else return fail('OWNER_REQUIRED')
    res.json({})
    return
  }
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
    if (
      room.persistent &&
      req.body.p_snapshot.media &&
      req.body.p_snapshot.media.mediaId !==
        (previous?.snapshot as { media?: { mediaId: string } })?.media?.mediaId
    )
      room.history = [req.body.p_snapshot.media, ...(room.history ?? [])].slice(
        0,
        20,
      )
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
      if (room.locked && !mine.has(roomId) && q.invite !== invites.get(roomId))
        return fail('INVITE_REQUIRED')
      if (!mine.has(roomId)) mine.set(roomId, !!room.persistent)
      profiles.set(userId, username)
      if (!room.participants.length) room.hostUserId = userId
      if (member) {
        member.online = true
        member.username = username
      } else
        room.participants.push({
          userId,
          username,
          isHost: room.hostUserId === userId,
          online: true,
        })
      break
    case 'leave_room':
      room.participants = room.participants.filter((p) => p.userId !== userId)
      if (!room.participants.length) {
        if (!room.persistent) room.status = 'closed'
      } else if (room.hostUserId === userId) {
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
  if (room.persistent && !room.participants.some((p) => p.online)) {
    const value = snapshots.get(roomId)
    const state = (value?.snapshot as { playback: PlaybackState })?.playback
    if (value && state?.isPlaying) {
      state.positionSeconds += (Date.now() - state.updatedAt) / 1000
      state.isPlaying = false
      state.revision++
      value.version++
    }
    const audio = music.get(roomId)
    if (audio?.playing) {
      audio.playing = false
      audio.revision++
    }
  }
  res.json(room)
})
app.listen(54329, '127.0.0.1')
