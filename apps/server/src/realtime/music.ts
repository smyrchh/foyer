import {
  musicSyncSchema,
  musicReadySchema,
  musicCommandSchema,
  type ClientToServerEvents,
  type ServerToClientEvents,
  type RoomSnapshot,
  type FeatureAck,
} from '@afterhours/contracts'
import type { Server } from 'socket.io'
import { musicStore } from '../services/music-state.js'

export function registerMusicEvents(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  loadRoom: (id: string) => Promise<RoomSnapshot>,
  store = musicStore,
) {
  io.on('connection', (socket) => {
    let start = Date.now(),
      count = 0
    async function handle<T>(
      roomId: string | undefined,
      ack: (reply: FeatureAck<T>) => void,
      apply: () => T,
    ) {
      if (typeof ack !== 'function') return
      try {
        if (Date.now() - start > 60000) {
          start = Date.now()
          count = 0
        }
        if (++count > 120) throw new Error('Too many music requests.')
        if (!roomId || !socket.rooms.has(roomId))
          throw new Error('Invalid room or music request.')
        const room = await loadRoom(roomId).catch(() => null)
        if (
          !room ||
          room.status !== 'open' ||
          !room.participants.some((p) => p.userId === socket.data.userId) ||
          !socket.rooms.has(roomId)
        )
          throw new Error('Rejoin this room to use music.')
        ack({ ok: true, value: apply() })
      } catch (error) {
        ack({
          ok: false,
          error: {
            code: 'MUSIC_REQUEST_FAILED',
            message:
              error instanceof Error ? error.message : 'Music request failed.',
          },
        })
      }
    }
    socket.on('music:sync', (input, ack) => {
      const data = musicSyncSchema.safeParse(input).data
      void handle(data?.roomId, ack, () => ({
        state: store.snapshot(data!.roomId),
        serverTime: Date.now(),
      }))
    })
    socket.on('music:command', (input, ack) => {
      const data = musicCommandSchema.safeParse(input).data
      void handle(data?.roomId, ack, () => {
        io.to(data!.roomId).emit(
          'music:state',
          store.command(data!, socket.data.userId),
        )
        return null
      })
    })
    socket.on('music:ready', (input, ack) => {
      const data = musicReadySchema.safeParse(input).data
      void handle(data?.roomId, ack, () => {
        io.to(data!.roomId).emit(
          'music:state',
          store.readiness(
            data!.roomId,
            socket.data.userId,
            data!.trackId,
            data!.ready,
          ),
        )
        return null
      })
    })
  })
}
