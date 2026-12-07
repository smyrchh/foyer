import { createServer } from 'node:http'
import { Server } from 'socket.io'
import { createApp } from './app.js'
import { env } from './config/env.js'
import { supabaseAdmin } from './services/supabase.js'
import { roomManagement } from './services/room-management.js'
import { registerRoomEvents } from './realtime/rooms.js'
import { registerPlaybackEvents } from './realtime/playback.js'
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
registerPlaybackEvents(io, roomManagement.snapshot)
server.listen(env.port, () =>
  console.log(`Afterhours server listening on ${env.port}`),
)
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
