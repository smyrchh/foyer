import { startTurnMonitor } from './services/turn-monitor.js'
import { iceProvider, registerTransfers } from './realtime/transfers.js'
import { PlaybackRecovery } from './services/playback-recovery.js'
import { playbackStateStore } from './realtime/playback.js'
import { subtitleStateStore } from './services/subtitle-state.js'
import { createServer } from 'node:http'
import { Server } from 'socket.io'
import { createApp } from './app.js'
import { env } from './config/env.js'
import { supabaseAdmin } from './services/supabase.js'
import { roomManagement } from './services/room-management.js'
import { registerMusicEvents } from './realtime/music.js'
import { registerRoomEvents } from './realtime/rooms.js'
import { registerPlaybackEvents } from './realtime/playback.js'
import { registerSubtitleEvents } from './realtime/subtitles.js'
import { clientRateLimitKey, operationLimit } from './realtime/rate-limit.js'
const server = createServer(createApp())
// Allow a full queue batch with JSON-escaped labels. File signaling has a
// smaller limit of its own, enforced before any membership query.
const io = new Server(server, {
  maxHttpBufferSize: 192 * 1024,
  cors: { origin: env.webOrigins },
})
const allowSocketByIp = operationLimit(60, 8192)
const allowSocketByUser = operationLimit(60, 8192)
io.use(async (socket, next) => {
  const ipKey = clientRateLimitKey(
    socket.handshake.headers,
    socket.handshake.address,
    env.nodeEnvironment === 'production',
  )
  if (!allowSocketByIp(ipKey)) return next(new Error('RATE_LIMITED'))
  socket.data.rateLimitIp = ipKey
  const token = socket.handshake.auth?.token
  if (typeof token !== 'string') return next(new Error('UNAUTHENTICATED'))
  const { data, error } = await supabaseAdmin.auth.getUser(token)
  if (error || !data.user) return next(new Error('UNAUTHENTICATED'))
  if (!allowSocketByUser(data.user.id)) return next(new Error('RATE_LIMITED'))
  socket.data.userId = data.user.id
  // Read expiry only after Auth has validated this exact token.
  if (token.split('.').length === 3) {
    try {
      const { exp } = JSON.parse(
        Buffer.from(token.split('.')[1], 'base64url').toString(),
      )
      if (!Number.isSafeInteger(exp) || exp * 1000 <= Date.now())
        throw new Error()
      socket.data.tokenExpiry = exp * 1000
    } catch {
      return next(new Error('UNAUTHENTICATED'))
    }
  }
  next()
})
// A refreshed Supabase token creates a replacement socket. Expire the old
// authenticated connection even if a suspended tab missed the refresh.
io.on('connection', (socket) => {
  const expiry: number | undefined = socket.data.tokenExpiry
  if (!expiry) return
  const expire = () => {
    socket.emit('room:error', {
      code: 'SESSION_EXPIRED',
      message: 'Your session expired. Refresh to reconnect.',
    })
    socket.disconnect(true)
  }
  const timeout = setTimeout(
    expire,
    Math.min(2147483647, Math.max(0, expiry - Date.now())),
  )
  socket.once('disconnect', () => clearTimeout(timeout))
})
registerRoomEvents(io)
const ice = iceProvider(process.env)
const turnMonitor = startTurnMonitor(process.env)
registerTransfers(
  io,
  roomManagement.snapshot,
  ice,
  roomManagement.manage,
  turnMonitor.completed,
)
registerMusicEvents(
  io,
  roomManagement.snapshot,
  undefined,
  roomManagement.manage,
)
const recovery = new PlaybackRecovery(
  supabaseAdmin,
  playbackStateStore,
  subtitleStateStore,
)
registerPlaybackEvents(
  io,
  roomManagement.snapshot,
  playbackStateStore,
  recovery,
)
registerSubtitleEvents(
  io,
  roomManagement.snapshot,
  subtitleStateStore,
  recovery,
)
server.listen(env.port, env.host, () =>
  console.log(`Foyer server listening on ${env.host}:${env.port}`),
)

let shuttingDown = false
function shutdown(signal: NodeJS.Signals) {
  if (shuttingDown) return
  shuttingDown = true
  console.info(`Received ${signal}; closing Foyer server`)

  const forceExit = setTimeout(() => {
    console.error('Graceful shutdown timed out')
    process.exit(1)
  }, 25_000)
  forceExit.unref()

  io.close(() => {
    turnMonitor.stop()
    clearTimeout(forceExit)
    process.exit(0)
  })
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)

server.on('error', (error: NodeJS.ErrnoException) => {
  turnMonitor.stop()
  if (error.code === 'EADDRINUSE') {
    console.error(
      `Port ${env.port} is already in use. Stop the existing Foyer server or set PORT to a free port.`,
    )
    process.exitCode = 1
    return
  }
  throw error
})
