import { z } from 'zod'
import {
  audioTrackSchema,
  can,
  musicSyncSchema,
  musicReadySchema,
  musicCommandSchema,
  type ClientToServerEvents,
  type ServerToClientEvents,
  type RoomSnapshot,
  type FeatureAck,
  type MusicAction,
  type Right,
} from '@afterhours/contracts'
import type { Server } from 'socket.io'
import { musicStore } from '../services/music-state.js'

const saved = z.object({
  queue: z.array(audioTrackSchema.extend({ id: z.string().uuid() })).max(100),
  trackId: z.string().uuid().nullable(),
  playing: z.boolean(),
  revision: z.number().int().nonnegative(),
  repeat: z.enum(['off', 'one', 'all']),
  position: z.number().nonnegative(),
  updatedAt: z.number(),
})
function right(type: MusicAction['type']): Right {
  switch (type) {
    case 'play':
    case 'pause':
      return 'musicPlay'
    case 'seek':
      return 'musicSeek'
    case 'next':
    case 'previous':
    case 'select':
    case 'ended':
      return 'skip'
    default:
      return type
  }
}

export function registerMusicEvents(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  loadRoom: (id: string) => Promise<RoomSnapshot>,
  store = musicStore,
  manage?: (uid: string, rid: string, input: object) => Promise<unknown>,
) {
  const tails = new Map<string, Promise<void>>()
  io.on('connection', (socket) => {
    let start = Date.now(),
      count = 0
    async function handle<T>(
      roomId: string | undefined,
      ack: (reply: FeatureAck<T>) => void,
      apply: (room: RoomSnapshot) => T | Promise<T>,
    ) {
      if (typeof ack !== 'function') return
      const prior = tails.get(roomId ?? '')
      let done!: () => void
      const tail = new Promise<void>((resolve) => {
        done = resolve
      })
      try {
        if (Date.now() - start > 60000) {
          start = Date.now()
          count = 0
        }
        if (++count > 120) throw new Error('Too many music requests.')
        if (!roomId || !socket.rooms.has(roomId))
          throw new Error('Invalid room or music request.')
        tails.set(roomId, tail)
        await prior
        const room = await loadRoom(roomId).catch(() => null)
        if (
          !room ||
          room.status !== 'open' ||
          !room.participants.some((p) => p.userId === socket.data.userId) ||
          !socket.rooms.has(roomId)
        )
          throw new Error('Rejoin this room to use music.')
        if (room.persistent && manage) {
          const data = await manage(socket.data.userId, roomId, {
            action: 'loadMusic',
          })
          const current = store.snapshot(roomId)
          if (data) {
            const value = saved.parse(data)
            if (value.revision > current.revision)
              Object.assign(current, value, {
                ready: {},
                sequence: current.sequence + 1,
              })
          }
        }
        ack({ ok: true, value: await apply(room) })
      } catch (error) {
        ack({
          ok: false,
          error: {
            code: 'MUSIC_REQUEST_FAILED',
            message:
              error instanceof Error && error.name === 'Error'
                ? error.message
                : 'Music request failed.',
          },
        })
      } finally {
        done()
        if (roomId && tails.get(roomId) === tail) tails.delete(roomId)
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
      void handle(data?.roomId, ack, async (room) => {
        if (!data || !can(room, socket.data.userId, right(data.action.type)))
          throw new Error('Room settings restrict this music control.')
        const before = structuredClone(store.snapshot(room.roomId))
        const state = store.command(data, socket.data.userId)
        if (room.persistent && manage) {
          try {
            await manage(socket.data.userId, room.roomId, {
              action: 'music',
              right: right(data.action.type),
              state: saved.parse(state),
              version: room.version,
            })
          } catch {
            Object.assign(state, before)
            throw new Error('Queue changed. Refresh and try again.')
          }
        }
        io.to(room.roomId).emit('music:state', state)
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
