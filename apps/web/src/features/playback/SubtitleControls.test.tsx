import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { RoomSocket } from '../../lib/room-socket'
import SubtitleControls from './SubtitleControls'
import type { SubtitleState } from '@afterhours/contracts'

vi.mock('./subtitles', () => ({
  clampSubtitleOffset: (value: number) => Math.round(value * 4) / 4,
  prepareSubtitleFile: vi.fn(async (file: File) => ({
    filename: file.name,
    format: 'srt',
    language: 'en',
    sizeBytes: 12,
    fingerprint: 'a'.repeat(64),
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
  const emitted: string[] = []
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
        _input: unknown,
        ack: (error: null, result: unknown) => void,
      ) => {
        emitted.push(event)
        const next = {
          ...subtitleState,
          participants: [{ userId: 'viewer', status: 'ready' as const }],
        }
        ack(null, { ok: true, value: next })
      },
    })),
  }
  return {
    socket: socket as unknown as RoomSocket,
    emit: (event: string, value: unknown) =>
      listeners.get(event)?.(value as never),
    emitted,
    listeners,
  }
}

afterEach(() => vi.restoreAllMocks())

describe('SubtitleControls', () => {
  it('loads a matching local subtitle track and revokes its Blob URL on unmount', async () => {
    const create = vi.fn(() => 'blob:local-subtitle')
    const revoke = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: create,
    })
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: revoke,
    })
    const socket = createSocket()
    const onTrack = vi.fn()
    const { unmount } = render(
      <SubtitleControls
        roomId={subtitleState.roomId}
        userId="viewer"
        mediaId={subtitleState.mediaId}
        isHost={false}
        socket={socket.socket}
        videoRef={{ current: document.createElement('video') }}
        onError={vi.fn()}
        onStatus={vi.fn()}
        onTrack={onTrack}
        onRoomState={vi.fn()}
      />,
    )
    socket.emit('subtitle:state', subtitleState)
    fireEvent.change(screen.getByLabelText('Choose local subtitle file'), {
      target: { files: [new File(['subtitle'], 'film.en.srt')] },
    })
    await waitFor(() =>
      expect(onTrack).toHaveBeenCalledWith({
        src: 'blob:local-subtitle',
        label: 'film.en.srt',
        language: 'en',
        enabled: true,
      }),
    )
    expect(socket.emitted).toContain('subtitle:ready')
    unmount()
    expect(revoke).toHaveBeenCalledWith('blob:local-subtitle')
  })
})
