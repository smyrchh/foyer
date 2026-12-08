import { describe, it, expect } from 'vitest'
import { MusicStore } from './music-state.js'
import type { MusicAction } from '@afterhours/contracts'

describe('shared music transport', () => {
  it('serializes peer edits and advances a completed track only once', () => {
    let now = 1000
    const store = new MusicStore(() => now),
      roomId = 'room'
    const s = store.snapshot(roomId)
    const issue = (
      action: MusicAction,
      revision = s.revision,
      user = 'viewer',
    ) =>
      store.command(
        { roomId, serverSessionId: s.serverSessionId, revision, action },
        user,
      )
    const track = {
      title: 'Song',
      artist: 'A',
      album: 'B',
      fingerprint: 'a'.repeat(64),
      duration: 10,
    }
    issue({ type: 'add', tracks: [track, track] })
    const [a, b] = s.queue
    expect(a.id).not.toBe(b.id)
    expect(() => issue({ type: 'play' })).toThrow('Match')
    store.readiness(roomId, 'viewer', a.id, true)
    issue({ type: 'play' })
    now += 4000
    issue({ type: 'pause' })
    expect(s.position).toBe(4)
    issue({ type: 'seek', position: 8 })
    issue({ type: 'play' })
    const rev = s.revision
    now += 2000
    issue({ type: 'ended' }, rev)
    expect(s.trackId).toBe(b.id)
    expect(() => issue({ type: 'ended' }, rev, 'host')).toThrow('queue changed')
    expect(s.ready).toEqual({})
    issue({ type: 'move', id: b.id, index: 0 })
    expect(s.queue[0].id).toBe(b.id)
    issue({ type: 'repeat', mode: 'one' })
    store.readiness(roomId, 'viewer', b.id, true)
    now += 10000
    issue({ type: 'ended' })
    expect(s.trackId).toBe(b.id)
    expect(s.position).toBe(0)
    issue({ type: 'shuffle' })
    expect(s.queue.map((t) => t.id).sort()).toEqual([a.id, b.id].sort())
    issue({ type: 'remove', id: b.id })
    expect(s.trackId).toBe(a.id)
    issue({ type: 'remove', id: a.id })
    expect(s.playing).toBe(false)
    expect(() =>
      store.command(
        {
          roomId,
          revision: s.revision,
          serverSessionId: 'old',
          action: { type: 'next' },
        },
        'viewer',
      ),
    ).toThrow()
  })
})
