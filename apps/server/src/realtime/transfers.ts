import { z } from 'zod'
import { createHmac } from 'node:crypto'
import type { Server } from 'socket.io'
import {
  can,
  leaseMs,
  transferLeaseSchema,
  transferRouteSchema,
  type TransferRoute,
  transferSignalSchema,
  type IceConfig,
  type RoomSnapshot,
  type ClientToServerEvents,
  type ServerToClientEvents,
} from '@foyer/contracts'

type Events = Server<ClientToServerEvents, ServerToClientEvents>
type Binding = {
  socketId: string
  session: string
  until: number
  sequence: number
}
// Only return temporary credentials for Cloudflare's documented relay hosts.
// Ignore any additional fields, including provider diagnostics.
const cloudflareResponse = z.object({
  iceServers: z
    .array(
      z.object({
        urls: z.array(z.string().max(256)).max(12),
        username: z.string().min(1).max(1024).optional(),
        credential: z.string().min(1).max(1024).optional(),
      }),
    )
    .max(8),
})
async function cloudflareIce(
  key: string,
  token: string,
  relay: boolean,
  stun: string[],
): Promise<IceConfig> {
  const response = await fetch(
    'https://rtc.live.cloudflare.com/v1/turn/keys/' +
      key +
      '/credentials/generate-ice-servers',
    {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ttl: 3600 }),
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
    },
  )
  if (!response.ok) throw new Error('TURN request failed')
  const { iceServers } = cloudflareResponse.parse(await response.json())
  const relays = iceServers.flatMap(({ urls, username, credential }) => {
    if (!username || !credential || username === token || credential === token)
      return []
    const approved = urls.filter((url) =>
      /^turns?:turn[.]cloudflare[.]com:(3478|5349|443|80)[?]transport=(udp|tcp)$/.test(
        url,
      ),
    )
    return approved.length ? [{ urls: approved, username, credential }] : []
  })
  if (!relays.length) throw new Error('No Cloudflare TURN servers')
  return {
    iceTransportPolicy: relay ? 'relay' : 'all',
    iceServers: relay ? relays : [{ urls: stun }, ...relays],
  }
}

export function iceProvider(source: NodeJS.ProcessEnv) {
  const servers = (value: string | undefined, pattern: RegExp) => {
    const urls =
      value
        ?.split(',')
        .map((v) => v.trim())
        .filter(Boolean) ?? []
    if (urls.length > 6 || urls.some((url) => !pattern.test(url)))
      throw new Error('Invalid ICE server URLs')
    return urls
  }
  const stun = servers(source.STUN_URLS, /^stuns?:[\w.:[\]-]+$/)
  const turn = servers(
    source.TURN_URLS,
    /^turns?:[\w.:[\]-]+(\?transport=(udp|tcp))?$/,
  )
  const secret = source.TURN_SECRET
  const relay = source.TURN_RELAY_ONLY === 'true'
  const key = source.TURN_KEY_ID?.trim()
  const token = source.TURN_KEY_API_TOKEN?.trim()
  if (key || token) {
    if (
      !key ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(key) ||
      !token ||
      turn.length ||
      secret
    )
      throw new Error(
        'Set both Cloudflare TURN keys and leave TURN_URLS and TURN_SECRET empty',
      )
    const discovery = stun.length ? stun : ['stun:stun.cloudflare.com:3478']
    return async (): Promise<IceConfig> => {
      try {
        return await cloudflareIce(key, token, relay, discovery)
      } catch (error) {
        if (relay) throw error
        console.warn(
          'Cloudflare TURN unavailable. Trying direct connections only.',
        )
        return { iceTransportPolicy: 'all', iceServers: [{ urls: discovery }] }
      }
    }
  }
  if (
    (relay && !turn.length) ||
    (turn.length && (!secret || secret.length < 24))
  )
    throw new Error('Configure TURN URLs and a server-side shared secret')
  return async (userId: string): Promise<IceConfig> => {
    const iceServers: IceConfig['iceServers'] = stun.length
      ? [{ urls: stun }]
      : []
    if (turn.length && secret) {
      const username = Math.floor(Date.now() / 1000) + 600 + ':' + userId
      iceServers.push({
        urls: turn,
        username,
        credential: createHmac('sha1', secret)
          .update(username)
          .digest('base64'),
      })
    }
    return { iceServers, iceTransportPolicy: relay ? 'relay' : 'all' }
  }
}

const denied = {
  ok: false,
  error: {
    code: 'TRANSFER_DENIED',
    message: 'Check room membership, transfer version and request limits.',
  },
} as const
export function registerTransfers(
  io: Events,
  load: (id: string) => Promise<RoomSnapshot>,
  config: ReturnType<typeof iceProvider>,
  record?: (uid: string, rid: string, input: object) => Promise<unknown>,
  onCompletion?: (route: TransferRoute['route']) => void,
) {
  const members = new Map<string, Binding>()
  const windows = new Map<
    string,
    {
      start: number
      signals: number
      lease: number
      ice: number
      offers: number
      reports: number
    }
  >()
  function limits(id: string) {
    const now = Date.now()
    let w = windows.get(id)
    if (!w || now - w.start >= 60000) {
      if (windows.size >= 4096) {
        for (const [key, v] of windows)
          if (now - v.start >= 60000) windows.delete(key)
        if (windows.size >= 4096) return
      }
      w = { start: now, signals: 0, lease: 0, ice: 0, offers: 0, reports: 0 }
      windows.set(id, w)
    }
    return w
  }
  function bound(roomId: string, uid: string) {
    const binding = members.get(roomId + ':' + uid)
    if (!binding || binding.until <= Date.now()) return
    const target = io.sockets.sockets.get(binding.socketId)
    if (
      target?.connected &&
      target.rooms.has(roomId) &&
      target.data.activeRoom === roomId &&
      target.data.userId === uid
    )
      return binding
  }
  io.on('connection', (socket) => {
    const uid: string = socket.data.userId
    let key = ''
    const clear = () => {
      if (members.get(key)?.socketId === socket.id) members.delete(key)
    }
    socket.once('disconnect', clear)
    const joined = (roomId: string) =>
      socket.connected &&
      socket.data.activeRoom === roomId &&
      socket.rooms.has(roomId)
    async function authorized(roomId: string) {
      if (!joined(roomId)) return
      const room = await load(roomId).catch(() => null)
      if (
        joined(roomId) &&
        room?.roomId === roomId &&
        room.status === 'open' &&
        room.participants.some((p) => p.userId === uid && p.online)
      )
        return room
    }
    let pending = false
    socket.on('transfer:lease', async (raw, ack) => {
      if (typeof ack !== 'function') return
      const q = limits(uid)
      const data = transferLeaseSchema.safeParse(raw).data
      if (!data || pending || !q || ++q.lease > 24) return ack(denied)
      pending = true
      const { roomId, session } = data
      const room = await authorized(roomId)
      pending = false
      if (!room) return ack(denied)
      const current = bound(roomId, uid)
      if (
        current &&
        current.session !== session &&
        current.socketId !== socket.id
      )
        return ack(denied)
      clear()
      key = roomId + ':' + uid
      const now = Date.now()
      const remainingMs = Math.min(
        leaseMs,
        (socket.data.tokenExpiry ?? Infinity) - now,
      )
      if (remainingMs <= 0) return ack(denied)
      members.set(key, {
        socketId: socket.id,
        session,
        until: now + remainingMs,
        sequence: current?.session === session ? current.sequence : 0,
      })
      if (!bound(roomId, uid)) return ack(denied)
      const peers = []
      for (const p of room.participants) {
        if (!p.online || p.userId === uid) continue
        const other = bound(roomId, p.userId)
        if (!other) continue
        peers.push({
          userId: p.userId,
          session: other.session,
          remainingMs: other.until - now,
        })
        if (!current || current.session !== session)
          io.to(other.socketId).emit('transfer:peer', {
            roomId,
            userId: uid,
            session,
            remainingMs,
          })
      }
      ack({ ok: true, value: { remainingMs, peers } })
    })
    socket.on('transfer:ice', async (raw, ack) => {
      if (typeof ack !== 'function') return
      const q = limits(uid)
      const data = transferLeaseSchema.safeParse(raw).data
      if (!data || !q || ++q.ice > 12) return ack(denied)
      const room = await authorized(data.roomId)
      const eligible = () => {
        const b = bound(data.roomId, uid)
        return b?.socketId === socket.id && b.session === data.session
      }
      if (
        !room ||
        !eligible() ||
        !room.participants.some(
          (p) => p.online && p.userId !== uid && bound(data.roomId, p.userId),
        )
      )
        return ack(denied)
      try {
        const value = await config(uid)
        // The requester may leave or reconnect during the provider round trip.
        if (!eligible()) return ack(denied)
        ack({ ok: true, value })
      } catch {
        // Never log the request, response, or credential values.
        console.warn('Transfer ICE configuration unavailable')
        ack(denied)
      }
    })
    // Serialize deliveries, including ICE bursts. A new snapshot is required for
    // each batch. Bound in-flight work independently of the minute window.
    let queue = Promise.resolve()
    let queued = 0
    let snapshot: ReturnType<typeof authorized> | undefined
    // Count at most one report per recent acceptance on this socket. A
    // disconnected receiver can finish offline, so totals are diagnostic.
    const accepted = new Map<string, 'accepted' | 'reported'>()
    socket.on('transfer:route', (raw) => {
      if (!onCompletion) return
      const q = limits(uid)
      if (!q || ++q.reports > 40) return
      const report = transferRouteSchema.safeParse(raw).data
      if (!report) return
      const current = bound(report.roomId, uid)
      if (current?.socketId !== socket.id || current.session !== report.session)
        return
      const id = [
        report.roomId,
        report.session,
        report.transferId,
        report.token,
      ].join(':')
      if (accepted.get(id) !== 'accepted') return
      accepted.set(id, 'reported')
      onCompletion(report.route)
    })
    socket.on('transfer:signal', (raw, ack) => {
      if (typeof ack !== 'function') return
      const q = limits(uid)
      if (!q || ++q.signals > 300 || queued >= 64) return ack(denied)
      const data = transferSignalSchema.safeParse(raw).data
      if (
        !data ||
        data.to === uid ||
        !joined(data.roomId) ||
        Buffer.byteLength(JSON.stringify(data)) > 24576
      )
        return ack(denied)
      if (['request', 'offer'].includes(data.body.type) && ++q.offers > 40)
        return ack(denied)
      const { roomId, to, session, target, sequence } = data
      if (bound(roomId, uid)?.socketId !== socket.id) return ack(denied)
      const check = (snapshot ??= authorized(roomId).finally(() => {
        snapshot = undefined
      }))
      queued++
      queue = queue
        .then(async () => {
          const room = await check
          const sender = bound(roomId, uid)
          const recipient = bound(roomId, to)
          if (
            room?.roomId !== roomId ||
            !room.participants.some((p) => p.online && p.userId === to) ||
            sender?.socketId !== socket.id ||
            sender.session !== session ||
            sequence <= sender.sequence ||
            !recipient ||
            recipient.session !== target
          )
            return ack(denied)
          if (data.body.type === 'offer') {
            if (!can(room, uid, 'offer')) return ack(denied)
            if (room.persistent)
              await record?.(uid, roomId, {
                action: 'file',
                file: data.body.file,
                version: room.version,
              })
            if (!joined(roomId) || bound(roomId, to) !== recipient)
              return ack(denied)
          }
          if (onCompletion && data.body.type === 'accept') {
            const id = [
              roomId,
              session,
              data.body.transferId,
              data.body.token,
            ].join(':')
            if (!accepted.has(id)) {
              if (accepted.size >= 32)
                accepted.delete(accepted.keys().next().value!)
              accepted.set(id, 'accepted')
            }
          }
          sender.sequence = sequence
          io.to(recipient.socketId).emit('transfer:signal', {
            ...data,
            from: uid,
          })
          ack({ ok: true, value: null })
        })
        .catch(() => ack(denied))
        .finally(() => {
          queued--
        })
    })
  })
}
