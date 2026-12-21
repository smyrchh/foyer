import { describe, expect, it } from 'vitest'
import { PlaybackOperationError, PlaybackStateStore } from './playback-state.js'
import type { LocalMediaMetadata, RoomSnapshot } from '@afterhours/contracts'

const room: RoomSnapshot = {
  roomId: '6ba7b810-9dad-11d1-80b4-00c04fd430c8',
  hostUserId: 'host',
  participants: [
    { userId: 'host', username: 'Host', isHost: true, online: true },
    { userId: 'viewer', username: 'Viewer', isHost: false, online: true },
  ],
  maxParticipants: 3,
  status: 'open',
}
const media: LocalMediaMetadata = {
  filename: 'film.mp4',
  sizeBytes: 1024,
  mimeType: 'video/mp4',
  durationSeconds: 120,
  fingerprint: 'a'.repeat(64),
}

describe('PlaybackStateStore', () => {
  it('replaces media with a fresh paused state and resets every readiness entry', () => {
    const store = new PlaybackStateStore(() => 1000)
    const selected = store.selectMedia(room.roomId, media, 'host')
    store.setReadiness(room.roomId, 'viewer', selected.media.mediaId, 'ready')
    const replacement = store.selectMedia(
      room.roomId,
      { ...media, filename: 'new.mp4' },
      'host',
    )

    expect(replacement.playback).toMatchObject({
      positionSeconds: 0,
      isPlaying: false,
      revision: 2,
    })
    expect(store.snapshot(room).participants).toEqual([
      { userId: 'host', status: 'checking' },
      { userId: 'viewer', status: 'waiting' },
    ])
  })

  it('rejects old media readiness and playback until the host is ready', () => {
    const store = new PlaybackStateStore(() => 1000)
    const selected = store.selectMedia(room.roomId, media, 'host')
    expect(
      store.setReadiness(room.roomId, 'viewer', 'outdated-id', 'ready'),
    ).toBe(false)
    expect(() =>
      store.command(
        {
          roomId: room.roomId,
          mediaId: selected.media.mediaId,
          expectedRevision: 1,
          action: 'play',
          positionSeconds: 5,
        },
        'host',
      ),
    ).toThrowError(PlaybackOperationError)
    store.setReadiness(room.roomId, 'host', selected.media.mediaId, 'ready')
    expect(
      store.command(
        {
          roomId: room.roomId,
          mediaId: selected.media.mediaId,
          expectedRevision: 1,
          action: 'play',
          positionSeconds: 5,
        },
        'host',
      ),
    ).toMatchObject({
      isPlaying: true,
      positionSeconds: 5,
      revision: 2,
      updatedAt: 1000,
    })
  })

  it('increments revisions, clamps positions, and clears readiness on departure', () => {
    let now = 1000
    const store = new PlaybackStateStore(() => now)
    const selected = store.selectMedia(room.roomId, media, 'host')
    store.setReadiness(room.roomId, 'host', selected.media.mediaId, 'ready')
    now = 2000
    store.command(
      {
        roomId: room.roomId,
        mediaId: selected.media.mediaId,
        expectedRevision: 1,
        action: 'play',
        positionSeconds: 10,
      },
      'host',
    )
    const seeking = store.command(
      {
        roomId: room.roomId,
        mediaId: selected.media.mediaId,
        expectedRevision: 2,
        action: 'seek',
        positionSeconds: 180,
      },
      'host',
    )
    expect(seeking.isPlaying).toBe(true)
    const paused = store.command(
      {
        roomId: room.roomId,
        mediaId: selected.media.mediaId,
        expectedRevision: 3,
        action: 'pause',
        positionSeconds: 180,
      },
      'host',
    )
    expect(paused).toMatchObject({
      isPlaying: false,
      positionSeconds: 120,
      revision: 4,
      updatedAt: 2000,
    })
    store.clearReadiness(room.roomId, 'host')
    expect(store.snapshot(room).participants[0]).toEqual({
      userId: 'host',
      status: 'waiting',
    })
  })
})

describe('shared buffering', () => {
  function playing() {
    let now = 1000
    const store = new PlaybackStateStore(() => now)
    const { roomId } = room
    const { mediaId } = store.selectMedia(roomId, media, 'host').media
    for (const id of ['viewer', 'host'])
      store.setReadiness(roomId, id, mediaId, 'ready')
    store.command(
      {
        roomId,
        mediaId,
        action: 'play',
        expectedRevision: 1,
        positionSeconds: 10,
      },
      'host',
    )
    now += 2500
    return {
      store,
      mediaId,
      roomId,
      advance: () => {
        now += 16000
      },
    }
  }
  const stall = { user: 'viewer', waiting: true }
  it('does not project a paused timestamp and waits for all current viewers', () => {
    const { store, advance } = playing()
    expect(store.buffering(room, stall)).toMatchObject({
      positionSeconds: 12.5,
      isPlaying: false,
      buffering: true,
    })
    expect(
      store.buffering(room, { user: 'host', waiting: true }),
    ).toBeUndefined()
    expect(
      store.buffering(room, { user: 'viewer', waiting: false }),
    ).toBeUndefined()
    advance()
    expect(store.buffering(room)).toMatchObject({
      positionSeconds: 12.5,
      isPlaying: true,
    })
  })
  it('ignores disconnected, unmatched and independent viewers', () => {
    const { store, roomId } = playing()
    expect(
      store.buffering({ ...room, policy: 'independent' }, stall),
    ).toBeUndefined()
    store.clearReadiness(roomId, 'viewer')
    expect(store.buffering(room, stall)).toBeUndefined()
    expect(
      store.buffering(
        { ...room, participants: [] },
        { user: 'host', waiting: true },
      ),
    ).toBeUndefined()
  })
  it('preserves deliberate pauses and ignores forged positions from play-only members', () => {
    const { store, mediaId, roomId } = playing()
    store.buffering(room, stall)
    const p = store.command(
      {
        roomId,
        mediaId,
        action: 'pause',
        positionSeconds: 88,
        expectedRevision: 3,
      },
      'viewer',
      false,
    )
    expect(p.positionSeconds).toBe(12.5)
    expect(store.buffering(room, { ...stall, waiting: false })).toBeUndefined()
    expect(store.playback(roomId).isPlaying).toBe(false)
  })
})
