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
const server = createServer(createApp())
const io = new Server(server, { cors: { origin: env.webOrigins } })
io.use(async (socket, next) => {
  const token = socket.handshake.auth?.token
  if (typeof token !== 'string') return next(new Error('UNAUTHENTICATED'))
  const { data, error } = await supabaseAdmin.auth.getUser(token)
  if (error || !data.user) return next(new Error('UNAUTHENTICATED'))
  socket.data.userId = data.user.id
  next()
})
registerRoomEvents(io)
registerMusicEvents(io, roomManagement.snapshot)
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
  console.log(`Afterhours server listening on ${env.host}:${env.port}`),
)

let shuttingDown = false
function shutdown(signal: NodeJS.Signals) {
  if (shuttingDown) return
  shuttingDown = true
  console.info(`Received ${signal}; closing Afterhours server`)

  const forceExit = setTimeout(() => {
    console.error('Graceful shutdown timed out')
    process.exit(1)
  }, 25_000)
  forceExit.unref()

  io.close(() => {
    clearTimeout(forceExit)
    process.exit(0)
  })
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(
      `Port ${env.port} is already in use. Stop the existing Afterhours server or set PORT to a free port.`,
    )
    process.exitCode = 1
    return
  }
  throw error
})
