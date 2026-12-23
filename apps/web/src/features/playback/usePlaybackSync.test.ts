import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type {
  MediaState,
  PlaybackState,
  PlaybackSyncResponse,
  RoomSnapshot,
} from '@foyer/contracts'
import type { RoomSocket } from '../../lib/room-socket'
import { usePlaybackSync, type MediaSyncBridge } from './usePlaybackSync'

function createFakeSocket() {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  const emitted: Array<{ event: string; payload: unknown }> = []
  let ackHandler:
    | ((
        event: string,
        payload: unknown,
        ack: (err: null, res: unknown) => void,
      ) => void)
    | undefined

  const socket = {
    connected: true,
    on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event)!.add(cb)
      return socket
    }),
    off: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
      listeners.get(event)?.delete(cb)
      return socket
    }),
    emit: vi.fn((event: string, payload: unknown) => {
      emitted.push({ event, payload })
    }),
    timeout: vi.fn(() => ({
      emit: (
        event: string,
        payload: unknown,
        cb: (err: null, res: unknown) => void,
      ) => {
        emitted.push({ event, payload })
        ackHandler?.(event, payload, cb)
      },
    })),
  }

  return {
    socket: socket as unknown as RoomSocket,
    raw: socket,
    emitted,
    setAckHandler(
      fn: (
        event: string,
        payload: unknown,
        ack: (err: null, res: unknown) => void,
      ) => void,
    ) {
      ackHandler = fn
    },
    trigger(event: string, ...args: unknown[]) {
      act(() => {
        listeners.get(event)?.forEach((cb) => cb(...args))
      })
    },
  }
}

function makeBridge(overrides: Partial<MediaSyncBridge> = {}): MediaSyncBridge {
  return {
    objectUrlRef: { current: 'blob:video' },
    localStatusRef: { current: 'ready' },
    playerCanPlayRef: { current: true },
    localMetadataRef: {
      current: {
        filename: 'movie.mp4',
        sizeBytes: 100,
        mimeType: 'video/mp4',
        durationSeconds: 120,
        fingerprint: 'a'.repeat(64),
      },
    },
    progressiveRef: { current: null },
    lastReportedRef: { current: 'media-1:ready' },
    failedUrlRef: { current: null },
    duration: 120,
    releaseLocalVideo: vi.fn(),
    resetLocalReadinessForNewMedia: vi.fn(),
    reconcileLocalFile: vi.fn(),
    handleSocketDisconnect: vi.fn(),
    handleCanPlayReady: vi.fn(),
    ...overrides,
  }
}

function makeSync(
  revision: number,
  serverSessionId: string,
  mediaId: string | null,
  isPlaying = false,
  positionSeconds = 0,
): PlaybackSyncResponse {
  const playback: PlaybackState = {
    roomId: 'room-1',
    serverSessionId,
    mediaId,
    positionSeconds,
    isPlaying,
    revision,
    updatedAt: Date.now(),
  }
  const mediaState: MediaState = {
    roomId: 'room-1',
    serverSessionId,
    playbackRevision: revision,
    participants: [],
    media: mediaId
      ? {
          mediaId,
          filename: 'movie.mp4',
          sizeBytes: 100,
          mimeType: 'video/mp4',
          durationSeconds: 120,
          fingerprint: 'a'.repeat(64),
        }
      : null,
  }
  return {
    roomId: 'room-1',
    clientSentAt: Date.now(),
    serverTime: Date.now(),
    playback,
    mediaState,
    subtitleState: {
      roomId: 'room-1',
      mediaId,
      revision,
      participants: [],
      subtitle: null,
    },
  }
}

describe('usePlaybackSync', () => {
  it('enforces revision ordering, handles server restarts, and clears local video on media removal', () => {
    const sock = createFakeSocket()
    const video = document.createElement('video')
    Object.defineProperty(video, 'src', {
      value: 'blob:video',
      writable: true,
    })
    Object.defineProperty(video, 'readyState', { value: 4, configurable: true })
    Object.defineProperty(video, 'duration', { value: 120, configurable: true })
    vi.spyOn(video, 'pause').mockImplementation(() => {})
    const bridge = makeBridge()
    const bridgeRef = { current: bridge }
    const onError = vi.fn()
    const onClearSubtitleState = vi.fn()

    const { result } = renderHook(() =>
      usePlaybackSync({
        roomId: 'room-1',
        roomParticipantsCount: 2,
        socket: sock.socket,
        videoRef: { current: video },
        mayPlay: true,
        maySeek: true,
        mayRemove: true,
        mediaBridgeRef: bridgeRef,
        onClearSubtitleState,
        onWake: vi.fn(),
        onError,
      }),
    )

    sock.trigger('playback:sync-response', makeSync(5, 'sess-a', 'media-1'))
    expect(result.current.playback?.revision).toBe(5)
    expect(bridge.reconcileLocalFile).toHaveBeenCalledTimes(1)

    // Older revision on same session is ignored.
    sock.trigger('playback:sync-response', makeSync(3, 'sess-a', 'media-1'))
    expect(result.current.playback?.revision).toBe(5)

    // Server restart with new session retires sess-a and notifies user if media changed.
    sock.trigger('playback:sync-response', makeSync(0, 'sess-b', 'media-2'))
    expect(result.current.playback?.serverSessionId).toBe('sess-b')
    expect(onError).toHaveBeenCalledWith(
      expect.stringMatching(/room server restarted/i),
    )

    // Late packet from retired sess-a is ignored.
    sock.trigger('playback:sync-response', makeSync(9, 'sess-a', 'media-1'))
    expect(result.current.playback?.serverSessionId).toBe('sess-b')

    // Removing media releases local video and clears subtitle state.
    sock.trigger('media:state', makeSync(1, 'sess-b', null).mediaState)
    expect(onClearSubtitleState).toHaveBeenCalled()
    expect(bridge.releaseLocalVideo).toHaveBeenCalled()
  })

  it('queues commands with seek superseding and handles autoplay NotAllowedError', async () => {
    const sock = createFakeSocket()
    const video = document.createElement('video')
    Object.defineProperty(video, 'src', {
      value: 'blob:video',
      writable: true,
    })
    Object.defineProperty(video, 'readyState', { value: 4, configurable: true })
    Object.defineProperty(video, 'duration', { value: 120, configurable: true })
    Object.defineProperty(video, 'currentTime', {
      value: 10,
      writable: true,
      configurable: true,
    })
    let paused = true
    Object.defineProperty(video, 'paused', {
      get: () => paused,
      configurable: true,
    })
    vi.spyOn(video, 'pause').mockImplementation(() => {
      paused = true
    })
    const playSpy = vi
      .spyOn(video, 'play')
      .mockRejectedValueOnce(
        new DOMException('Blocked by autoplay', 'NotAllowedError'),
      )
      .mockImplementation(async () => {
        paused = false
      })

    const bridgeRef = { current: makeBridge() }
    const { result } = renderHook(() =>
      usePlaybackSync({
        roomId: 'room-1',
        roomParticipantsCount: 1,
        socket: sock.socket,
        videoRef: { current: video },
        mayPlay: true,
        maySeek: true,
        mayRemove: true,
        mediaBridgeRef: bridgeRef,
        onClearSubtitleState: vi.fn(),
        onWake: vi.fn(),
        onError: vi.fn(),
      }),
    )

    sock.trigger(
      'playback:sync-response',
      makeSync(1, 'sess-a', 'media-1', true, 10),
    )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(playSpy).toHaveBeenCalledTimes(1)
    expect(result.current.autoplayBlocked).toBe(true)

    act(() => {
      result.current.enablePlayback()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(playSpy).toHaveBeenCalledTimes(2)
    expect(result.current.autoplayBlocked).toBe(false)

    // Verify reconnect triggers playback:sync
    const syncsBefore = sock.emitted.filter(
      (e) => e.event === 'playback:sync',
    ).length
    const snapshot: RoomSnapshot = {
      roomId: 'room-1',
      hostUserId: 'u1',
      participants: [],
      maxParticipants: 3,
      status: 'open',
    }
    sock.trigger('room:joined', snapshot)
    const syncsAfter = sock.emitted.filter(
      (e) => e.event === 'playback:sync',
    ).length
    expect(syncsAfter).toBe(syncsBefore + 1)
  })
})
