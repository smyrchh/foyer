import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SubtitleState } from '@foyer/contracts'
import type { RoomSocket } from '../../lib/room-socket'
import { useSubtitles } from './useSubtitles'

vi.mock('./subtitles', () => ({
  clampSubtitleOffset: (value: number) => Math.round(value * 4) / 4,
  prepareSubtitleFile: vi.fn(async (file: File) => ({
    filename: file.name,
    format: 'srt' as const,
    language: 'en',
    sizeBytes: file.size,
    fingerprint: file.name.includes('mismatch')
      ? 'f'.repeat(64)
      : 'a'.repeat(64),
    cues: [{ startSeconds: 1, endSeconds: 2, text: 'Hello' }],
  })),
  serializeWebVtt: vi.fn(() => 'WEBVTT\n\n'),
  subtitleMatches: (
    local: { fingerprint: string },
    remote: { fingerprint: string },
  ) => local.fingerprint === remote.fingerprint,
}))

const subtitleState: SubtitleState = {
  roomId: '11111111-1111-4111-8111-111111111111',
  mediaId: '22222222-2222-4222-8222-222222222222',
  serverSessionId: 'sess-1',
  subtitle: {
    subtitleId: '33333333-3333-4333-8333-333333333333',
    filename: 'film.en.srt',
    format: 'srt',
    language: 'en',
    sizeBytes: 12,
    fingerprint: 'a'.repeat(64),
    revision: 1,
  },
  participants: [{ userId: 'viewer', status: 'waiting' }],
  revision: 1,
}

function createSocket() {
  const listeners = new Map<string, (value: never) => void>()
  const emitted: Array<{ event: string; input: unknown }> = []
  const socket = {
    on: vi.fn((event: string, callback: (value: never) => void) => {
      listeners.set(event, callback)
      return socket
    }),
    off: vi.fn((event: string) => {
      listeners.delete(event)
      return socket
    }),
    timeout: vi.fn(() => ({
      emit: (
        event: string,
        input: unknown,
        ack: (error: null, result: unknown) => void,
      ) => {
        emitted.push({ event, input })
        ack(null, {
          ok: true,
          value: {
            ...subtitleState,
            participants: [{ userId: 'viewer', status: 'ready' }],
          },
        })
      },
    })),
  }
  return {
    socket: socket as unknown as RoomSocket,
    emit: (event: string, value: unknown) =>
      act(() => {
        listeners.get(event)?.(value as never)
      }),
    emitted,
  }
}

afterEach(() => vi.restoreAllMocks())

describe('useSubtitles', () => {
  it('recovers readiness after disconnect/sync, detects mismatches, and cleans up Blob URLs', async () => {
    let urlCounter = 0
    const create = vi.fn(() => `blob:sub-${++urlCounter}`)
    const revoke = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: create,
    })
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: revoke,
    })

    const sock = createSocket()
    const onStatus = vi.fn()
    const onTrack = vi.fn()
    const { result, unmount } = renderHook(() =>
      useSubtitles({
        roomId: subtitleState.roomId,
        userId: 'viewer',
        mediaId: subtitleState.mediaId,
        isHost: false,
        socket: sock.socket,
        videoRef: { current: document.createElement('video') },
        onStatus,
        onTrack,
        onRoomState: vi.fn(),
      }),
    )

    sock.emit('subtitle:state', subtitleState)
    expect(result.current.localStatus).toBe('waiting')

    await act(async () => {
      await result.current.chooseFile(new File(['bad'], 'mismatch.srt'))
    })
    expect(result.current.localStatus).toBe('mismatch')
    expect(result.current.problem).toMatch(/differ/i)

    await act(async () => {
      await result.current.chooseFile(new File(['good'], 'film.en.srt'))
    })
    expect(result.current.localStatus).toBe('ready')
    expect(result.current.trackUrl).toBe('blob:sub-1')

    // Simulate socket disconnect followed by sync-response recovery.
    sock.emit('disconnect', undefined)
    expect(result.current.localStatus).toBe('checking')

    sock.emit('playback:sync-response', {
      roomId: subtitleState.roomId,
      subtitleState,
    })
    expect(result.current.localStatus).toBe('ready')
    expect(
      sock.emitted.filter((item) => item.event === 'subtitle:ready').length,
    ).toBeGreaterThanOrEqual(2)

    unmount()
    expect(revoke).toHaveBeenCalledWith('blob:sub-1')
  })
})
