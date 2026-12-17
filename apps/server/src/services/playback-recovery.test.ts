import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { PlaybackRecovery } from './playback-recovery.js'
import { PlaybackStateStore } from './playback-state.js'
import { SubtitleStateStore } from './subtitle-state.js'

const roomId = '6ba7b810-9dad-11d1-80b4-00c04fd430c8'
const media = {
  filename: 'original.mkv',
  sizeBytes: 1024,
  mimeType: 'video/x-matroska' as const,
  durationSeconds: 120,
  fingerprint: 'a'.repeat(64),
}
function database() {
  let saved: { version: number; snapshot: unknown } | null = null
  let fail = false
  const db = {
    async rpc(name: string, args: Record<string, unknown>) {
      if (name === 'load_playback_snapshot')
        return { data: structuredClone(saved), error: null }
      if (fail || args.p_version !== (saved?.version ?? 0))
        return { data: null, error: new Error('write rejected') }
      saved = {
        version: (saved?.version ?? 0) + 1,
        snapshot: structuredClone(args.p_snapshot),
      }
      return { data: saved.version, error: null }
    },
  } as unknown as SupabaseClient
  return {
    db,
    fail: () => {
      fail = true
    },
    saved: () => saved,
  }
}

describe('durable playback recovery', () => {
  it('recovers original identity, projects downtime and rejects pre-restart commands', async () => {
    let now = 1000
    const databaseState = database()
    const video = new PlaybackStateStore(() => now)
    const subtitles = new SubtitleStateStore()
    const recovery = new PlaybackRecovery(databaseState.db, video, subtitles)
    let mediaId = ''
    await recovery.run(roomId, 'host', async () => {
      mediaId = video.selectMedia(roomId, media, 'host').media.mediaId
      subtitles.setMedia(roomId, mediaId)
      video.setReadiness(roomId, 'host', mediaId, 'ready')
      video.command(
        {
          roomId,
          mediaId,
          expectedRevision: 1,
          action: 'play',
          positionSeconds: 10,
        },
        'host',
      )
      await recovery.save(roomId, 'host')
    })
    const freshVideo = new PlaybackStateStore(() => now)
    const restarted = new PlaybackRecovery(
      databaseState.db,
      freshVideo,
      new SubtitleStateStore(),
    )
    now = 41000
    await restarted.run(roomId, 'host', async () => {
      expect(freshVideo.playback(roomId)).toMatchObject({
        revision: 2,
        positionSeconds: 10,
        updatedAt: 1000,
      })
      // Readiness is ephemeral and must be reported again by the browser.
      expect(() =>
        freshVideo.command(
          {
            roomId,
            mediaId,
            expectedRevision: 2,
            action: 'pause',
            positionSeconds: 50,
          },
          'host',
        ),
      ).toThrow('HOST_NOT_READY')
      freshVideo.setReadiness(roomId, 'host', mediaId, 'ready')
      expect(() =>
        freshVideo.command(
          {
            roomId,
            mediaId,
            expectedRevision: 2,
            serverSessionId: 'retired-process',
            action: 'pause',
            positionSeconds: 50,
          },
          'host',
        ),
      ).toThrow('STALE_PLAYBACK')
      expect(freshVideo.checkpointPosition(roomId)).toBe(true)
      expect(freshVideo.playback(roomId)).toMatchObject({
        revision: 2,
        positionSeconds: 50,
        updatedAt: 41000,
      })
      expect(freshVideo.checkpointPosition(roomId)).toBe(false)
      await restarted.save(roomId, 'host', false)
    })
    expect(databaseState.saved()).toMatchObject({
      version: 2,
      snapshot: { media: { ...media, mediaId } },
    })
    expect(JSON.stringify(databaseState.saved())).not.toContain('readiness')
  })

  it('serializes simultaneous commands and rolls back a failed durable write', async () => {
    const databaseState = database()
    const video = new PlaybackStateStore()
    const subtitles = new SubtitleStateStore()
    const recovery = new PlaybackRecovery(databaseState.db, video, subtitles)
    let mediaId = ''
    await recovery.run(roomId, 'host', async () => {
      mediaId = video.selectMedia(roomId, media, 'host').media.mediaId
      subtitles.setMedia(roomId, mediaId)
      video.setReadiness(roomId, 'host', mediaId, 'ready')
      await recovery.save(roomId, 'host')
    })
    const command = (expectedRevision: number) =>
      recovery.run(roomId, 'host', async () => {
        video.command(
          {
            roomId,
            mediaId,
            expectedRevision,
            action: 'seek',
            positionSeconds: 20,
          },
          'host',
        )
        await recovery.save(roomId, 'host')
      })
    const results = await Promise.allSettled([command(1), command(1)])
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
    expect(video.playback(roomId).revision).toBe(2)
    databaseState.fail()
    await expect(command(2)).rejects.toThrow('could not be saved')
    expect(video.playback(roomId).revision).toBe(2)
    expect(databaseState.saved()?.version).toBe(2)
  })

  it('does not run restoration when snapshot loading rejects a non-member', async () => {
    const db = {
      rpc: async (_name: string, args: Record<string, unknown>) => {
        expect(args).toMatchObject({ p_room_id: roomId, p_user_id: 'outsider' })
        return { data: null, error: new Error('NOT_IN_ROOM') }
      },
    } as unknown as SupabaseClient
    const video = new PlaybackStateStore()
    const recovery = new PlaybackRecovery(db, video, new SubtitleStateStore())
    let restored = false
    await expect(
      recovery.run(roomId, 'outsider', async () => {
        restored = true
      }),
    ).rejects.toThrow('Playback recovery unavailable')
    expect(restored).toBe(false)
    expect(video.playback(roomId).mediaId).toBeNull()
  })
})

it('rolls back video, readiness and subtitle identity together when saving removal fails', async () => {
  const db = database()
  const video = new PlaybackStateStore()
  const subtitles = new SubtitleStateStore()
  const recovery = new PlaybackRecovery(db.db, video, subtitles)
  const { mediaId } = video.selectMedia(roomId, media, 'host').media
  subtitles.setMedia(roomId, mediaId)
  video.setReadiness(roomId, 'host', mediaId, 'ready')
  await recovery.save(roomId, 'host')
  const previous = video.checkpoint(roomId)
  const previousSubtitles = subtitles.checkpoint(roomId)
  db.fail()
  await expect(
    recovery.run(roomId, 'host', async () => {
      video.removeMedia({
        roomId,
        mediaId,
        expectedRevision: 1,
        serverSessionId: previous.playback.serverSessionId,
      })
      subtitles.setMedia(roomId, null)
      await recovery.save(roomId, 'host')
    }),
  ).rejects.toThrow('could not be saved')
  expect(video.checkpoint(roomId)).toEqual(previous)
  expect(subtitles.checkpoint(roomId)).toEqual(previousSubtitles)
  expect(db.saved()).toMatchObject({
    version: 1,
    snapshot: { media: { mediaId } },
  })
})
