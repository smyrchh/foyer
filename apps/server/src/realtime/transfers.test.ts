import { createServer } from 'node:http'
import { randomUUID, createHmac } from 'node:crypto'
import { Server } from 'socket.io'
import { io, type Socket } from 'socket.io-client'
import { expect, it, vi } from 'vitest'
import type { RoomSnapshot, PrivateSignal, FeatureAck } from '@foyer/contracts'
import { iceProvider, registerTransfers } from './transfers.js'

it('issues time-limited relay credentials without exposing the permanent key', async () => {
  const secret = randomUUID()
  const config = await iceProvider({
    STUN_URLS: 'stun:localhost:3478',
    TURN_URLS: 'turns:localhost:443?transport=tcp',
    TURN_SECRET: secret,
    TURN_RELAY_ONLY: 'true',
  })('alice')
  const { username, credential } = config.iceServers[1]
  expect(config.iceTransportPolicy).toBe('relay')
  expect(Number(username!.split(':')[0]) - Date.now() / 1000).toBeCloseTo(
    600,
    -1,
  )
  expect(credential).toBe(
    createHmac('sha1', secret).update(username!).digest('base64'),
  )
  expect(JSON.stringify(config)).not.toContain(secret)
  expect(() => iceProvider({ TURN_URLS: 'turn:host:1234' })).toThrow()
  expect(() => iceProvider({ STUN_URLS: 'stun:user@host' })).toThrow()
})

it('requests short-lived Cloudflare credentials without forwarding the long-lived key', async () => {
  const source = { TURN_KEY_ID: 'demo-key', TURN_KEY_API_TOKEN: randomUUID() }
  const url = 'turns:turn.cloudflare.com:443?transport=tcp'
  const temporary = {
    urls: [url],
    username: 'temporary-user',
    credential: 'temporary-password',
  }
  const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json(
      {
        iceServers: [
          { urls: ['stun:stun.cloudflare.com:3478'] },
          {
            ...temporary,
            urls: [url, 'turn:untrusted.invalid:3478'],
            extra: source.TURN_KEY_API_TOKEN,
          },
        ],
      },
      { status: 201 },
    ),
  )
  try {
    const config = await iceProvider(source)('alice')
    expect(request).toHaveBeenCalledWith(
      'https://rtc.live.cloudflare.com/v1/turn/keys/demo-key/credentials/generate-ice-servers',
      expect.objectContaining({
        method: 'POST',
        redirect: 'error',
        body: JSON.stringify({ ttl: 3600 }),
        headers: expect.objectContaining({
          Authorization: 'Bearer ' + source.TURN_KEY_API_TOKEN,
        }),
      }),
    )
    expect(config).toEqual({
      iceTransportPolicy: 'all',
      iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }, temporary],
    })
    expect(
      await iceProvider({ ...source, TURN_RELAY_ONLY: 'true' })('bob'),
    ).toEqual({ iceTransportPolicy: 'relay', iceServers: [temporary] })
    expect(() => iceProvider({ TURN_KEY_ID: 'only' })).toThrow()
    expect(() => iceProvider({ ...source, TURN_SECRET: 'mixed' })).toThrow()
    request.mockRejectedValueOnce(new Error('timeout'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(await iceProvider(source)('alice')).toEqual({
        iceTransportPolicy: 'all',
        iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }],
      })
      expect(warn).toHaveBeenCalledOnce()
    } finally {
      warn.mockRestore()
    }
    request.mockResolvedValueOnce(new Response('Denied', { status: 403 }))
    await expect(
      iceProvider({ ...source, TURN_RELAY_ONLY: 'true' })('bob'),
    ).rejects.toThrow('TURN request failed')
    request.mockResolvedValueOnce(Response.json({ iceServers: [] }))
    await expect(
      iceProvider({ ...source, TURN_RELAY_ONLY: 'true' })('bob'),
    ).rejects.toThrow('No Cloudflare TURN servers')
  } finally {
    request.mockRestore()
  }
})

it('authorizes both members, targets one leased socket and rejects stale, oversized and unauthorized signaling', async () => {
  const http = createServer()
  const server = new Server(http)
  const roomId = randomUUID()
  const users = Array.from({ length: 4 }, () => randomUUID())
  const sessions = users.map(() => randomUUID())
  const room: RoomSnapshot = {
    roomId,
    status: 'open',
    hostUserId: users[0],
    participants: users.slice(0, 3).map((userId, i) => ({
      userId,
      username: String(i),
      online: true,
      isHost: i === 0,
    })),
    maxParticipants: 3,
  }
  server.use((s, next) => {
    s.data.userId = users[s.handshake.auth.index]
    s.data.activeRoom = roomId
    if (s.handshake.auth.index === 3) s.data.tokenExpiry = Date.now() - 1
    next()
  })
  server.on('connection', (s) => {
    s.join(roomId)
  })
  const provideIce = vi.fn(iceProvider({}))
  registerTransfers(server, async () => room, provideIce)
  const sockets: Socket[] = []
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  try {
    const address = http.address()
    if (!address || typeof address === 'string')
      throw new Error('No loopback port')
    const request = (
      i: number,
      event: string,
      input: unknown,
    ): Promise<FeatureAck<unknown>> =>
      sockets[i].timeout(3000).emitWithAck('transfer:' + event, input)
    for (let index = 0; index < users.length; index++) {
      const client = io('http://127.0.0.1:' + address.port, {
        auth: { index },
        forceNew: true,
      })
      sockets.push(client)
      const reply = await request(index, 'lease', {
        roomId,
        session: sessions[index],
      })
      expect(reply.ok).toBe(index !== 3)
      if (index === 0) {
        const alone = await request(0, 'ice', { roomId, session: sessions[0] })
        expect(alone.ok).toBe(false)
        expect(provideIce).not.toHaveBeenCalled()
      }
    }
    const delivered = vi.fn<(m: PrivateSignal) => void>(),
      unexpected = vi.fn()
    sockets[1].on('transfer:signal', delivered)
    sockets[2].on('transfer:signal', unexpected)
    const signal = {
      version: 1,
      roomId,
      session: sessions[0],
      to: users[1],
      target: sessions[1],
      sequence: 1,
      body: { type: 'connect' },
    }
    const send = (update: object = {}) =>
      request(0, 'signal', { ...signal, ...update })
    expect((await send()).ok).toBe(true)
    await vi.waitFor(() =>
      expect(delivered).toHaveBeenCalledWith({ ...signal, from: users[0] }),
    )
    expect((await send()).ok).toBe(false)
    expect(
      (await request(3, 'signal', { ...signal, session: sessions[3] })).ok,
    ).toBe(false)
    for (const patch of [
      { from: users[2] },
      { target: randomUUID() },
      { session: randomUUID() },
      { roomId: randomUUID() },
      { version: 2 },
      { to: users[3] },
      {
        body: {
          type: 'sdp-offer',
          sdp: 'x'.repeat(17000),
          attempt: randomUUID(),
          restart: false,
        },
      },
    ]) {
      expect((await send({ sequence: 2, ...patch })).ok).toBe(false)
    }
    room.grants = []
    const offer = {
      ...signal,
      session: sessions[2],
      body: {
        type: 'offer',
        transferId: randomUUID(),
        token: randomUUID(),
        file: {
          name: 'a.mp4',
          size: 20,
          hash: 'a'.repeat(64),
          blockSize: 1048576,
        },
      },
    }
    expect((await request(2, 'signal', offer)).ok).toBe(false)
    delete room.grants
    const ice = () => request(0, 'ice', { roomId, session: sessions[0] })
    // The denied solo request above also counts against the rate limit.
    for (let i = 0; i < 11; i++) expect((await ice()).ok).toBe(true)
    expect((await ice()).ok).toBe(false)
    const member = server.sockets.sockets.get(sockets[2].id!)!
    member.data.tokenExpiry = Date.now() + 3000
    const renew = () => request(2, 'lease', { roomId, session: sessions[2] })
    const short = await renew()
    expect(short.ok).toBe(true)
    if (short.ok) {
      const remaining = (short.value as { remainingMs: number }).remainingMs
      expect(remaining).toBeGreaterThan(0)
      expect(remaining).toBeLessThanOrEqual(3000)
    }
    member.data.tokenExpiry = Date.now() - 1
    expect((await renew()).ok).toBe(false)
    expect(
      (await send({ to: users[2], target: sessions[2], sequence: 2 })).ok,
    ).toBe(false)
    expect((await request(2, 'ice', { roomId, session: sessions[2] })).ok).toBe(
      false,
    )
    room.participants.splice(1, 1)
    expect((await send({ sequence: 3 })).ok).toBe(false)
    room.status = 'expired'
    expect(
      (await request(0, 'lease', { roomId, session: sessions[0] })).ok,
    ).toBe(false)
    expect(unexpected).not.toHaveBeenCalled()
    expect(delivered).toHaveBeenCalledTimes(1)
  } finally {
    sockets.forEach((s) => s.close())
    await server.close()
  }
})

it('counts each valid receiver route once after its exact transfer token is accepted', async () => {
  const http = createServer()
  const server = new Server(http)
  const roomId = randomUUID()
  const users = [randomUUID(), randomUUID()]
  const sessions = [randomUUID(), randomUUID()]
  const room: RoomSnapshot = {
    roomId,
    status: 'open',
    hostUserId: users[0],
    participants: users.map((userId, i) => ({
      userId,
      username: String(i),
      online: true,
      isHost: i === 0,
    })),
    maxParticipants: 3,
  }
  server.use((socket, next) => {
    socket.data.userId = users[socket.handshake.auth.index]
    socket.data.activeRoom = roomId
    next()
  })
  server.on('connection', (socket) => socket.join(roomId))
  const completion = vi.fn()
  registerTransfers(
    server,
    async () => room,
    iceProvider({}),
    undefined,
    completion,
  )
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const address = http.address()
  if (!address || typeof address === 'string')
    throw new Error('No loopback port')
  const sockets: Socket[] = []
  try {
    for (const [i] of users.entries()) {
      const socket = io('http://127.0.0.1:' + address.port, {
        auth: { index: i },
        forceNew: true,
      })
      sockets.push(socket)
      await new Promise<void>((resolve, reject) =>
        socket.once('connect', resolve).once('connect_error', reject),
      )
      expect(
        (
          await socket
            .timeout(3000)
            .emitWithAck('transfer:lease', { roomId, session: sessions[i] })
        ).ok,
      ).toBe(true)
    }
    const report = {
      roomId,
      session: sessions[1],
      transferId: randomUUID(),
      token: randomUUID(),
      route: 'relayed' as const,
    }
    sockets[1].emit('transfer:route', report)
    await sockets[1].timeout(3000).emitWithAck('transfer:signal', {
      roomId,
      session: sessions[1],
      to: users[0],
      target: sessions[0],
      version: 1,
      sequence: 1,
      body: {
        type: 'accept',
        transferId: report.transferId,
        token: report.token,
      },
    })
    for (const invalid of [
      { ...report, token: randomUUID() },
      { ...report, session: sessions[0] },
      { ...report, roomId: randomUUID() },
      { ...report, route: 'unknown' as const, extra: true },
    ])
      sockets[1].emit('transfer:route', invalid)
    sockets[1].emit('transfer:route', report)
    sockets[1].emit('transfer:route', { ...report, route: 'direct' as const })
    await vi.waitFor(() => expect(completion).toHaveBeenCalledTimes(1))
    expect(completion).toHaveBeenCalledWith('relayed')
    expect(completion.mock.calls).toEqual([['relayed']])
  } finally {
    sockets.forEach((socket) => socket.close())
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
