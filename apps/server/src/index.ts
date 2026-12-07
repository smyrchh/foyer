import { createServer } from 'node:http'
import { Server } from 'socket.io'
import { createApp } from './app.js'
import { env } from './config/env.js'
import { supabaseAdmin } from './services/supabase.js'
import { registerRoomEvents } from './realtime/rooms.js'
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
server.listen(env.port, () =>
  console.log(`Afterhours server listening on ${env.port}`),
)
