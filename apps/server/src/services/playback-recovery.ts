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

  constructor(
    private db: SupabaseClient,
    private video: PlaybackStateStore,
    private subtitles: SubtitleStateStore,
  ) {}

  async serialized(roomId: string, action: () => Promise<void>) {
    const previous = this.tails.get(roomId) ?? Promise.resolve()
    let release!: () => void
    const tail = new Promise<void>((resolve) => {
      release = resolve
    })
    this.tails.set(roomId, tail)
    await previous
    try {
      await action()
    } finally {
      release()
      if (this.tails.get(roomId) === tail) this.tails.delete(roomId)
    }
  }

  async run(roomId: string, userId: string, action: () => Promise<void>) {
    return this.serialized(roomId, async () => {
      const { data, error } = await this.db.rpc('load_playback_snapshot', {
        p_room_id: roomId,
        p_user_id: userId,
      })
      if (error) throw new Error('Playback recovery unavailable')
      const version = data?.version ?? 0
      const known = this.video.version(roomId)
      // The load also enforces the caller's lease. Never hydrate the same
      // checkpoint over live readiness, or accept a regressing version.
      if (
        !Number.isSafeInteger(version) ||
        version < known ||
        (data && !data.snapshot)
      )
        throw new Error('Invalid or stale recovery version')
      if (version > known) {
        const state = snapshotSchema.parse(data.snapshot)
        if (
          state.playback.roomId !== roomId ||
          state.playback.mediaId !== (state.media?.mediaId ?? null) ||
          state.subtitle.mediaId !== state.playback.mediaId
        )
          throw new Error('Invalid stored media identity')
        const current = this.video.playback(roomId)
        if (
          state.playback.revision < current.revision ||
          state.subtitle.revision <
            this.subtitles.checkpoint(roomId).revision ||
          (state.playback.revision === current.revision &&
            state.playback.mediaId !== current.mediaId)
        )
          throw new Error('Stale recovery revision')
        this.video.restore(roomId, state.media, state.playback)
        this.subtitles.restore(roomId, state.subtitle)
        this.video.markSaved(roomId, version)
        this.trace('restore', roomId)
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
    })
  }

  private trace(operation: string, roomId: string) {
    if (
      process.env.NODE_ENV === 'production' ||
      process.env.DEBUG_PLAYBACK !== '1'
    )
      return
    const { revision, updatedAt, positionSeconds, isPlaying } =
      this.video.playback(roomId)
    console.debug('afterhours.persistence', {
      operation,
      serverTime: Date.now(),
      version: this.video.version(roomId),
      revision,
      updatedAt,
      positionSeconds,
      isPlaying,
    })
  }

  async save(
    roomId: string,
    userId: string,
    hostCommand = true,
    settings?: number,
    action?: string,
  ) {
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
    const { data, error } = await this.db.rpc(
      settings === undefined ? 'save_playback_snapshot' : 'save_room_command',
      {
        ...(settings === undefined
          ? {}
          : { p_settings: settings, p_action: action }),
        p_room_id: roomId,
        p_version: this.video.version(roomId),
        p_snapshot: snapshot,
        p_user_id: userId,
        p_host_command: hostCommand,
      },
    )
    if (error || data !== this.video.version(roomId) + 1) {
      this.trace('save-rejected', roomId)
      throw new Error('Playback could not be saved; synchronize and retry')
    }
    this.video.markSaved(roomId, data)
    this.trace(hostCommand ? 'command' : 'checkpoint', roomId)
  }
}
