import { describe, expect, it } from 'vitest'
import { SubtitleStateStore } from './subtitle-state.js'
import type { RoomSnapshot } from '@afterhours/contracts'

const room: RoomSnapshot = {
  roomId: '11111111-1111-4111-8111-111111111111',
  hostUserId: 'host-user',
  participants: [
    { userId: 'host-user', username: 'Host', isHost: true, online: true },
    { userId: 'viewer-user', username: 'Viewer', isHost: false, online: true },
  ],
  maxParticipants: 3,
  status: 'open',
}

const subtitle = {
  subtitleId: '22222222-2222-4222-8222-222222222222',
  filename: 'movie.en.srt',
  format: 'srt' as const,
  language: 'en',
  sizeBytes: 128,
  fingerprint: 'a'.repeat(64),
}

describe('SubtitleStateStore', () => {
  it('keeps subtitle readiness independent per authenticated participant', () => {
    const store = new SubtitleStateStore()
    store.setMedia(room.roomId, '33333333-3333-4333-8333-333333333333')
    const selected = store.select(
      room,
      '33333333-3333-4333-8333-333333333333',
      subtitle,
    )!
    expect(selected.participants.map(({ status }) => status)).toEqual([
      'waiting',
      'waiting',
    ])
    const ready = store.setReadiness(
      room,
      'viewer-user',
      subtitle.subtitleId,
      selected.revision,
      'ready',
    )!
    expect(ready.participants.map(({ status }) => status)).toEqual([
      'waiting',
      'ready',
    ])
  })

  it('rejects readiness for stale subtitle revisions and unknown tracks', () => {
    const store = new SubtitleStateStore()
    store.setMedia(room.roomId, '33333333-3333-4333-8333-333333333333')
    const selected = store.select(
      room,
      '33333333-3333-4333-8333-333333333333',
      subtitle,
    )!
    expect(
      store.setReadiness(
        room,
        'viewer-user',
        subtitle.subtitleId,
        selected.revision - 1,
        'ready',
      ),
    ).toBeNull()
    expect(
      store.setReadiness(
        room,
        'viewer-user',
        'unknown',
        selected.revision,
        'ready',
      ),
    ).toBeNull()
  })

  it('resets track metadata and participant readiness when media changes', () => {
    const store = new SubtitleStateStore()
    store.setMedia(room.roomId, '33333333-3333-4333-8333-333333333333')
    const selected = store.select(
      room,
      '33333333-3333-4333-8333-333333333333',
      subtitle,
    )!
    store.setReadiness(
      room,
      'viewer-user',
      subtitle.subtitleId,
      selected.revision,
      'ready',
    )
    expect(
      store.setMedia(room.roomId, '44444444-4444-4444-8444-444444444444'),
    ).toBe(true)
    const next = store.snapshot(room)
    expect(next.subtitle).toBeNull()
    expect(next.mediaId).toBe('44444444-4444-4444-8444-444444444444')
    expect(next.participants.map(({ status }) => status)).toEqual([
      'skipped',
      'skipped',
    ])
  })

  it('allows a participant to skip without removing the room track', () => {
    const store = new SubtitleStateStore()
    store.setMedia(room.roomId, '33333333-3333-4333-8333-333333333333')
    const selected = store.select(
      room,
      '33333333-3333-4333-8333-333333333333',
      subtitle,
    )!
    const skipped = store.setReadiness(
      room,
      'viewer-user',
      subtitle.subtitleId,
      selected.revision,
      'skipped',
    )!
    expect(skipped.subtitle).not.toBeNull()
    expect(skipped.participants[1].status).toBe('skipped')
  })
})
