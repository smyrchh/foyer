import { serverSessionId } from './server-session.js'
import { randomUUID } from 'node:crypto'
import type {
  LocalMediaMetadata,
  MediaParticipantStatus,
  MediaState,
  PlaybackCommandInput,
  PlaybackState,
  RoomMediaMetadata,
  RoomSnapshot,
} from '@afterhours/contracts'

type RoomPlayback = {
  blockers?: Map<string, number>
  durableVersion?: number
  media: RoomMediaMetadata | null
  readiness: Map<string, MediaParticipantStatus>
  playback: PlaybackState
}

export class PlaybackStateStore {
  private readonly rooms = new Map<string, RoomPlayback>()

  constructor(private readonly now: () => number = Date.now) {}

  version(roomId: string) {
    return this.rooms.get(roomId)?.durableVersion ?? 0
  }

  markSaved(roomId: string, version: number) {
    this.get(roomId).durableVersion = version
  }

  checkpoint(roomId: string): RoomPlayback {
    return structuredClone(this.get(roomId))
  }
  rollback(roomId: string, state: RoomPlayback) {
    this.rooms.set(roomId, state)
  }

  restore(
    roomId: string,
    media: RoomMediaMetadata | null,
    playback: PlaybackState,
  ) {
    const previous = this.rooms.get(roomId)
    this.rooms.set(roomId, {
      media,
      playback: { ...playback, serverSessionId },
      readiness:
        previous?.media?.mediaId === media?.mediaId
          ? (previous?.readiness ?? new Map())
          : new Map(),
    })
  }

  private get(roomId: string): RoomPlayback {
    let state = this.rooms.get(roomId)
    if (!state) {
      state = {
        media: null,
        readiness: new Map(),
        playback: {
          serverSessionId,
          roomId,
          mediaId: null,
          playbackRate: 1,
          positionSeconds: 0,
          isPlaying: false,
          revision: 0,
          updatedAt: this.now(),
        },
      }
      this.rooms.set(roomId, state)
    }
    return state
  }

  snapshot(room: RoomSnapshot): MediaState {
    const state = this.get(room.roomId)
    return {
      roomId: room.roomId,
      serverSessionId,
      playbackRevision: state.playback.revision,
      media: state.media,
      participants: room.participants.map(({ userId }) => ({
        userId,
        status: state.readiness.get(userId) ?? 'waiting',
      })),
    }
  }

  checkpointPosition(roomId: string) {
    const state = this.get(roomId)
    if (!state.media || !state.playback.isPlaying) return false
    const now = this.now()
    const elapsed = Math.max(0, now - state.playback.updatedAt)
    const position = state.playback.positionSeconds + elapsed / 1000
    const ended = position >= state.media.durationSeconds
    if (!ended && elapsed < 30000) return false
    state.playback = {
      ...state.playback,
      positionSeconds: Math.min(state.media.durationSeconds, position),
      isPlaying: !ended,
      revision: state.playback.revision + Number(ended),
      updatedAt: now,
    }
    return true
  }

  playback(roomId: string): PlaybackState {
    return { ...this.get(roomId).playback }
  }

  selectMedia(
    roomId: string,
    metadata: LocalMediaMetadata,
    hostUserId: string,
  ) {
    const state = this.get(roomId)
    const media: RoomMediaMetadata = { ...metadata, mediaId: randomUUID() }
    state.blockers = undefined
    state.media = media
    state.readiness.clear()
    state.readiness.set(hostUserId, 'checking')
    state.playback = {
      serverSessionId,
      roomId,
      mediaId: media.mediaId,
      positionSeconds: 0,
      isPlaying: false,
      revision: state.playback.revision + 1,
      updatedAt: this.now(),
    }
    return { media, playback: { ...state.playback } }
  }

  removeMedia(
    input: Pick<
      PlaybackCommandInput,
      'roomId' | 'mediaId' | 'expectedRevision' | 'serverSessionId'
    >,
  ) {
    const state = this.get(input.roomId)
    if (
      input.serverSessionId !== serverSessionId ||
      state.media?.mediaId !== input.mediaId ||
      state.playback.revision !== input.expectedRevision
    )
      throw new PlaybackOperationError('STALE_PLAYBACK')

    state.blockers = undefined
    state.media = null
    state.readiness.clear()
    state.playback = {
      ...state.playback,
      mediaId: null,
      buffering: undefined,
      isPlaying: false,
      positionSeconds: 0,
      playbackRate: 1,
      revision: state.playback.revision + 1,
      updatedAt: this.now(),
    }
  }

  setReadiness(
    roomId: string,
    userId: string,
    mediaId: string,
    status: MediaParticipantStatus,
  ) {
    const state = this.get(roomId)
    if (!state.media || state.media.mediaId !== mediaId) return false
    state.readiness.set(userId, status)
    return true
  }

  clearReadiness(roomId: string, userId: string) {
    this.rooms.get(roomId)?.readiness.delete(userId)
  }

  removeRoom(roomId: string) {
    this.rooms.delete(roomId)
  }

  // Holds belong to this playback revision only. A manual command replaces
  // the hold, including a deliberate pause at exactly the same position.
  buffering(room: RoomSnapshot, report?: { user: string; waiting: boolean }) {
    const state = this.get(room.roomId)
    const p = state.playback
    if (!state.media || (!p.isPlaying && !p.buffering)) return
    const now = this.now()
    const blockers = (state.blockers ??= new Map())
    if (report) {
      if (report.waiting) blockers.set(report.user, now + 15000)
      else blockers.delete(report.user)
    }
    for (const [id, expiry] of blockers) {
      if (
        room.policy === 'independent' ||
        expiry <= now ||
        state.readiness.get(id) !== 'ready' ||
        !room.participants.some((m) => m.online && m.userId === id)
      )
        blockers.delete(id)
    }
    if (Boolean(p.buffering) === Boolean(blockers.size)) return
    const positionSeconds = Math.min(
      state.media.durationSeconds,
      p.positionSeconds +
        (p.isPlaying ? Math.max(0, now - p.updatedAt) / 1000 : 0),
    )
    if (positionSeconds >= state.media.durationSeconds) return
    state.playback = {
      ...p,
      positionSeconds,
      updatedAt: now,
      revision: p.revision + 1,
      isPlaying: !blockers.size,
      buffering: !!blockers.size,
    }
    return this.playback(room.roomId)
  }

  command(
    input: PlaybackCommandInput,
    hostUserId: string,
    maySeek = true,
  ): PlaybackState {
    const state = this.get(input.roomId)
    if (!state.media) throw new PlaybackOperationError('MEDIA_NOT_SELECTED')
    if (input.serverSessionId && input.serverSessionId !== serverSessionId)
      throw new PlaybackOperationError('STALE_PLAYBACK')
    if (
      state.media.mediaId !== input.mediaId ||
      state.playback.revision !== input.expectedRevision
    )
      throw new PlaybackOperationError('STALE_PLAYBACK')
    if (state.readiness.get(hostUserId) !== 'ready')
      throw new PlaybackOperationError('HOST_NOT_READY')

    // A play-only member must not smuggle a seek through the playhead field.
    if (!maySeek && input.action === 'seek')
      throw new PlaybackOperationError('NOT_HOST')
    state.blockers = undefined
    const anchor = state.playback
    const projected =
      anchor.positionSeconds +
      (anchor.isPlaying ? Math.max(0, this.now() - anchor.updatedAt) / 1000 : 0)
    const positionSeconds = Math.min(
      maySeek
        ? input.positionSeconds
        : input.action === 'play' && projected >= state.media.durationSeconds
          ? 0
          : projected,
      state.media.durationSeconds,
    )
    state.playback = {
      serverSessionId,
      roomId: input.roomId,
      mediaId: state.media.mediaId,
      playbackRate: 1,
      positionSeconds,
      isPlaying:
        input.action === 'play'
          ? true
          : input.action === 'pause'
            ? false
            : state.playback.isPlaying,
      revision: state.playback.revision + 1,
      updatedAt: this.now(),
    }
    return { ...state.playback }
  }
}

export class PlaybackOperationError extends Error {
  constructor(public readonly code: string) {
    super(code)
  }
}
