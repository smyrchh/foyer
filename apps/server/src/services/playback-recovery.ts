import { z } from 'zod'
import { localMediaSchema, subtitleMetadataSchema } from '@afterhours/contracts'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { PlaybackStateStore } from './playback-state.js'
import type { SubtitleStateStore } from './subtitle-state.js'

const snapshotSchema = z.object({
  media: localMediaSchema.extend({ mediaId: z.string().uuid() }).nullable(),
  playback: z.object({
    roomId: z.string().uuid(),
    mediaId: z.string().uuid().nullable(),
    positionSeconds: z.number().finite().nonnegative(),
    isPlaying: z.boolean(),
    playbackRate: z.literal(1).default(1),
    revision: z.number().int().nonnegative(),
    updatedAt: z.number().finite(),
    serverSessionId: z.string().optional(),
  }),
  subtitle: z.object({
    mediaId: z.string().uuid().nullable(),
    subtitle: subtitleMetadataSchema.nullable(),
    revision: z.number().int().nonnegative(),
  }),
})

export class PlaybackRecovery {
  private tails = new Map<string, Promise<void>>()
  private versions = new Map<string, number>()
  constructor(
    private db: SupabaseClient,
    private video: PlaybackStateStore,
    private subtitles: SubtitleStateStore,
  ) {}

  async run(roomId: string, userId: string, action: () => Promise<void>) {
    const previous = this.tails.get(roomId) ?? Promise.resolve()
    let release!: () => void
    const tail = new Promise<void>((resolve) => {
      release = resolve
    })
    this.tails.set(roomId, tail)
    await previous
    try {
      const { data, error } = await this.db.rpc('load_playback_snapshot', {
        p_room_id: roomId,
        p_user_id: userId,
      })
      if (error) throw new Error('Playback recovery unavailable')
      this.versions.set(roomId, data?.version ?? 0)
      if (data?.snapshot) {
        const state = snapshotSchema.parse(data.snapshot)
        if (
          state.playback.roomId !== roomId ||
          state.playback.mediaId !== (state.media?.mediaId ?? null) ||
          state.subtitle.mediaId !== state.playback.mediaId
        )
          throw new Error('Invalid stored media identity')
        this.video.restore(roomId, state.media, state.playback)
        this.subtitles.restore(roomId, state.subtitle)
      }
      const beforeVideo = this.video.checkpoint(roomId)
      const beforeSubtitles = this.subtitles.checkpoint(roomId)
      try {
        await action()
      } catch (error) {
        this.video.rollback(roomId, beforeVideo)
        this.subtitles.rollback(roomId, beforeSubtitles)
        throw error
      }
    } finally {
      release()
      if (this.tails.get(roomId) === tail) {
        this.tails.delete(roomId)
        this.versions.delete(roomId)
      }
    }
  }

  async save(roomId: string, userId: string, hostCommand = true) {
    const room = {
      roomId,
      hostUserId: '',
      participants: [],
      maxParticipants: 3 as const,
      status: 'open' as const,
    }
    const sub = this.subtitles.snapshot(room)
    const snapshot = snapshotSchema.parse({
      media: this.video.snapshot(room).media,
      playback: this.video.playback(roomId),
      subtitle: {
        mediaId: sub.mediaId,
        subtitle: sub.subtitle,
        revision: sub.revision,
      },
    })
    const { data, error } = await this.db.rpc('save_playback_snapshot', {
      p_room_id: roomId,
      p_version: this.versions.get(roomId) ?? 0,
      p_snapshot: snapshot,
      p_user_id: userId,
      p_host_command: hostCommand,
    })
    if (error)
      throw new Error('Playback could not be saved; synchronize and retry')
    this.versions.set(roomId, data)
  }
}
