import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MediaState, PlaybackState } from '@foyer/contracts'
import type { RoomSocket } from '../../lib/room-socket'
import { useMediaSource } from './useMediaSource'
import type { MediaSyncBridge } from './usePlaybackSync'

vi.mock('./engine/prepare', () => ({
  prepare: vi.fn(async () => ({
    url: 'blob:prepared-video',
    info: {
      container: 'mp4',
      duration: 90,
      video: [{ id: 1, codec: 'avc', parameter: 'avc1.42E01E' }],
      audio: [{ id: 2, codec: 'aac', parameter: 'mp4a.40.2' }],
      captions: [],
      primaryVideo: 1,
      primaryAudio: 2,
    },
    mode: 'Direct playback',
    start: 0,
    dispose: vi.fn(),
  })),
}))

vi.mock('./media', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./media')>()
  return {
    ...actual,
    createFileMetadata: vi.fn(
      async (file: File, durationSeconds: number, mimeType: 'video/mp4') => ({
        filename: file.name,
        sizeBytes: file.size,
        mimeType,
        durationSeconds,
        fingerprint: 'b'.repeat(64),
      }),
    ),
  }
})

afterEach(() => {
  vi.restoreAllMocks()
})

function createSocket() {
  const emitted: Array<{ event: string; input: unknown }> = []
  const socket = {
    connected: true,
    timeout: vi.fn(() => ({
      emit: (
        event: string,
        input: unknown,
        cb: (err: null, res: unknown) => void,
      ) => {
        emitted.push({ event, input })
        if (event === 'media:select') {
          const mediaState: MediaState = {
            roomId: 'room-1',
            serverSessionId: 'sess-1',
            playbackRevision: 1,
            participants: [{ userId: 'host', status: 'checking' }],
            media: {
              ...(input as { media: MediaState['media'] }).media!,
              mediaId: 'media-1',
            },
          }
          const playback: PlaybackState = {
            roomId: 'room-1',
            serverSessionId: 'sess-1',
            mediaId: 'media-1',
            positionSeconds: 0,
            isPlaying: false,
            revision: 1,
            updatedAt: Date.now(),
          }
          cb(null, { ok: true, value: { mediaState, playback } })
        } else if (event === 'media:ready') {
          cb(null, {
            ok: true,
            value: {
              roomId: 'room-1',
              serverSessionId: 'sess-1',
              playbackRevision: 1,
              participants: [{ userId: 'host', status: 'ready' }],
              media: {
                mediaId: 'media-1',
                filename: 'clip.mp4',
                sizeBytes: 12,
                mimeType: 'video/mp4',
                durationSeconds: 90,
                fingerprint: 'b'.repeat(64),
              },
            },
          })
        }
      },
    })),
  }
  return { socket: socket as unknown as RoomSocket, emitted }
}

describe('useMediaSource', () => {
  it('marks unsupported files without disrupting playback and cleans up prepared sources on release', async () => {
    const revoke = vi.fn()
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: revoke,
    })
    const { socket, emitted } = createSocket()
    const video = document.createElement('video')
    vi.spyOn(video, 'pause').mockImplementation(() => {})
    vi.spyOn(video, 'load').mockImplementation(() => {})

    const mediaStateRef = { current: null as MediaState | null }
    const playbackRef = { current: null as PlaybackState | null }
    const hydratedRef = { current: true }
    const clockOffsetRef = { current: 0 }
    const retiredSessionsRef = { current: new Set<string | undefined>() }
    const removalRef = { current: null as string | null }
    const mediaBridgeRef = { current: null as MediaSyncBridge | null }
    const setError = vi.fn()

    const { result } = renderHook(() =>
      useMediaSource({
        roomId: 'room-1',
        userId: 'host',
        socket,
        maySelect: true,
        videoRef: { current: video },
        mediaState: mediaStateRef.current,
        mediaStateRef,
        playbackRef,
        hydratedRef,
        clockOffsetRef,
        retiredSessionsRef,
        removalRef,
        mediaBridgeRef,
        invalidatePlay: vi.fn(),
        resetPlaybackRefs: vi.fn(),
        applyCurrentPlayback: vi.fn(),
        acceptSelectedMedia: (ms, pb) => {
          mediaStateRef.current = ms
          playbackRef.current = pb
        },
        sendSnapshot: vi.fn(),
        finishSync: vi.fn(),
        markSeekDeferred: vi.fn(),
        setPlayerStatus: vi.fn(),
        setCurrentTime: vi.fn(),
        setError,
        setDragging: vi.fn(),
        onResetSubtitles: vi.fn(),
        onResetUiOnRelease: vi.fn(),
      }),
    )

    // Reject unsupported extension.
    await act(async () => {
      await result.current.chooseFile(new File(['bad'], 'notes.txt'))
    })
    expect(result.current.localStatus).toBe('unsupported')
    expect(setError).toHaveBeenCalledWith(
      expect.stringMatching(/Choose an MP4, WebM or MKV/i),
    )

    // Select a valid MP4, load metadata, and report canplay ready.
    const clip = new File(['video-bytes!'], 'clip.mp4', { type: 'video/mp4' })
    await act(async () => {
      await result.current.chooseFile(clip)
    })
    expect(result.current.objectUrl).toBe('blob:prepared-video')
    expect(result.current.localStatus).toBe('checking')

    Object.defineProperty(video, 'src', {
      value: 'blob:prepared-video',
      writable: true,
      configurable: true,
    })
    await act(async () => {
      await result.current.onMetadataLoaded({
        currentTarget: video,
      } as React.SyntheticEvent<HTMLVideoElement>)
    })
    expect(result.current.localMetadata?.filename).toBe('clip.mp4')

    await act(async () => {
      mediaBridgeRef.current?.handleCanPlayReady(video)
    })
    expect(emitted.map((e) => e.event)).toEqual(['media:select', 'media:ready'])
    expect(result.current.localStatus).toBe('ready')

    act(() => {
      result.current.releaseLocalVideo()
    })
    expect(result.current.objectUrl).toBeNull()
    expect(result.current.localStatus).toBe('waiting')
    expect(revoke).toHaveBeenCalledWith('blob:prepared-video')
  })
})
