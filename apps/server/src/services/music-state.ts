import { randomInt, randomUUID } from 'node:crypto'
import type { MusicCommand, MusicState } from '@afterhours/contracts'
import { serverSessionId } from './server-session.js'

export class MusicStore {
  private rooms = new Map<string, MusicState>()
  constructor(private now = Date.now) {}
  snapshot(roomId: string): MusicState {
    let state = this.rooms.get(roomId)
    if (!state) {
      state = {
        roomId,
        serverSessionId,
        revision: 0,
        sequence: 0,
        queue: [],
        trackId: null,
        playing: false,
        position: 0,
        updatedAt: this.now(),
        repeat: 'off',
        ready: {},
      }
      this.rooms.set(roomId, state)
    }
    return state
  }
  clear(roomId: string) {
    this.rooms.delete(roomId)
  }
  forget(roomId: string, userId: string) {
    const s = this.rooms.get(roomId)
    if (s && userId in s.ready) {
      delete s.ready[userId]
      s.sequence++
    }
  }
  readiness(roomId: string, userId: string, trackId: string, ready: boolean) {
    const s = this.snapshot(roomId)
    if (s.trackId !== trackId) throw new Error('Track changed.')
    s.ready[userId] = ready
    s.sequence++
    return s
  }
  command(input: MusicCommand, userId: string) {
    const s = this.snapshot(input.roomId)
    if (
      s.revision !== input.revision ||
      s.serverSessionId !== input.serverSessionId
    )
      throw new Error('The queue changed. Try again.')
    const now = this.now()
    const item = s.queue.find((t) => t.id === s.trackId)
    const position = Math.min(
      item?.duration ?? 0,
      s.position + (s.playing ? Math.max(0, now - s.updatedAt) / 1000 : 0),
    )
    const select = (id: string | null) => {
      if (s.trackId !== id) s.ready = {}
      s.trackId = id
      s.position = 0
      s.updatedAt = now
      if (!id) s.playing = false
    }
    const a = input.action
    if ('id' in a && !s.queue.some((t) => t.id === a.id))
      throw new Error('Track no longer in queue.')
    switch (a.type) {
      case 'add':
        if (s.queue.length + a.tracks.length > 100)
          throw new Error('Queue holds up to 100 tracks.')
        s.queue.push(...a.tracks.map((t) => ({ ...t, id: randomUUID() })))
        if (!s.trackId) select(s.queue[0].id)
        break
      case 'remove': {
        const i = s.queue.findIndex((t) => t.id === a.id)
        s.queue.splice(i, 1)
        if (s.trackId === a.id)
          select(s.queue[Math.min(i, s.queue.length - 1)]?.id ?? null)
        break
      }
      case 'move': {
        const i = s.queue.findIndex((t) => t.id === a.id)
        const [track] = s.queue.splice(i, 1)
        s.queue.splice(a.index, 0, track)
        break
      }
      case 'shuffle':
        for (let i = s.queue.length - 1; i > 0; i--) {
          const j = randomInt(i + 1)
          ;[s.queue[i], s.queue[j]] = [s.queue[j], s.queue[i]]
        }
        break
      case 'repeat':
        s.repeat = a.mode
        break
      case 'select':
        select(a.id)
        break
      case 'next':
      case 'previous':
      case 'ended': {
        if (!item) throw new Error('Queue is empty.')
        if (
          a.type === 'ended' &&
          (!s.playing || !s.ready[userId] || position < item.duration - 0.5)
        )
          throw new Error('Track is still playing.')
        const index = s.queue.indexOf(item)
        if (a.type === 'ended' && s.repeat === 'one') select(item.id)
        else if (
          a.type === 'ended' &&
          index === s.queue.length - 1 &&
          s.repeat === 'off'
        ) {
          s.playing = false
          s.position = item.duration
          s.updatedAt = now
        } else
          select(
            s.queue[
              (index + (a.type === 'previous' ? -1 : 1) + s.queue.length) %
                s.queue.length
            ].id,
          )
        break
      }
      case 'play':
      case 'pause':
      case 'seek':
        if (!item) throw new Error('Queue is empty.')
        if (a.type === 'play' && !s.ready[userId])
          throw new Error('Match your local file first.')
        s.position =
          a.type === 'seek'
            ? Math.min(item.duration, a.position)
            : a.type === 'play' && position >= item.duration
              ? 0
              : position
        if (a.type !== 'seek') s.playing = a.type === 'play'
        s.updatedAt = now
        break
    }
    s.sequence++
    s.revision++
    return s
  }
}
export const musicStore = new MusicStore()
