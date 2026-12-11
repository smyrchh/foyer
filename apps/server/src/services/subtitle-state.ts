import { serverSessionId } from './server-session.js'
import type {
  RoomSnapshot,
  SubtitleMetadata,
  SubtitleState,
  SubtitleStatus,
} from '@afterhours/contracts'

type StoredSubtitleState = {
  mediaId: string | null
  subtitle: SubtitleMetadata | null
  revision: number
  readiness: Map<string, SubtitleStatus>
}

export class SubtitleStateStore {
  private readonly rooms = new Map<string, StoredSubtitleState>()

  checkpoint(roomId: string): StoredSubtitleState {
    return structuredClone(this.get(roomId))
  }
  rollback(roomId: string, state: StoredSubtitleState) {
    this.rooms.set(roomId, state)
  }

  restore(
    roomId: string,
    state: Pick<SubtitleState, 'mediaId' | 'subtitle' | 'revision'>,
  ) {
    const previous = this.rooms.get(roomId)
    this.rooms.set(roomId, {
      ...state,
      readiness:
        previous?.revision === state.revision ? previous.readiness : new Map(),
    })
  }

  private get(roomId: string): StoredSubtitleState {
    let state = this.rooms.get(roomId)
    if (!state) {
      state = {
        mediaId: null,
        subtitle: null,
        revision: 0,
        readiness: new Map(),
      }
      this.rooms.set(roomId, state)
    }
    return state
  }

  snapshot(room: RoomSnapshot): SubtitleState {
    const state = this.get(room.roomId)
    return {
      serverSessionId,
      roomId: room.roomId,
      mediaId: state.mediaId,
      subtitle: state.subtitle ? { ...state.subtitle } : null,
      revision: state.revision,
      participants: room.participants.map(({ userId }) => ({
        userId,
        status:
          state.readiness.get(userId) ??
          (state.subtitle ? 'waiting' : 'skipped'),
      })),
    }
  }

  setMedia(roomId: string, mediaId: string | null) {
    const state = this.get(roomId)
    if (state.mediaId === mediaId) return false
    state.mediaId = mediaId
    state.subtitle = null
    state.revision += 1
    state.readiness.clear()
    return true
  }

  select(
    room: RoomSnapshot,
    mediaId: string,
    subtitle: Omit<SubtitleMetadata, 'revision'> | null,
  ) {
    const state = this.get(room.roomId)
    if (state.mediaId !== mediaId) return null
    state.revision += 1
    state.subtitle = subtitle ? { ...subtitle, revision: state.revision } : null
    state.readiness.clear()
    return this.snapshot(room)
  }

  setReadiness(
    room: RoomSnapshot,
    userId: string,
    subtitleId: string,
    revision: number,
    status: Exclude<SubtitleStatus, 'waiting'>,
  ) {
    const state = this.get(room.roomId)
    if (
      !state.subtitle ||
      state.subtitle.subtitleId !== subtitleId ||
      state.revision !== revision
    )
      return null
    state.readiness.set(userId, status)
    return this.snapshot(room)
  }

  clearReadiness(roomId: string, userId: string) {
    this.rooms.get(roomId)?.readiness.delete(userId)
  }

  removeRoom(roomId: string) {
    this.rooms.delete(roomId)
  }
}

export const subtitleStateStore = new SubtitleStateStore()
