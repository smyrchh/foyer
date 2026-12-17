import { act, fireEvent, render, screen } from '@testing-library/react'
import { it, expect, vi } from 'vitest'
import type {
  PlaybackSyncResponse,
  RoomSnapshot,
  PlaybackState,
} from '@afterhours/contracts'
import type { RoomSocket } from '../../lib/room-socket'
import LocalPlaybackRoom from './LocalPlaybackRoom'

it('keeps newer media when a late sync arrives, supports focus/ambient toggles, and retires the old server after a restart', () => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  })
  try {
    const room: RoomSnapshot = {
      roomId: 'room',
      hostUserId: 'host',
      participants: [],
      maxParticipants: 3,
      status: 'open',
    }
    const listeners = new Map<string, Set<(value: never) => void>>()
    function emit(event: string, value: unknown) {
      act(() => {
        listeners.get(event)?.forEach((fn) => fn(value as never))
      })
    }
    const socket = {
      connected: true,
      emit: vi.fn(),
      on: (name: string, fn: (value: never) => void) => {
        if (!listeners.has(name)) listeners.set(name, new Set())
        listeners.get(name)!.add(fn)
      },
      off: (name: string, fn: (value: never) => void) =>
        listeners.get(name)?.delete(fn),
    } as unknown as RoomSocket
    function snapshot(
      revision: number,
      id: string,
      filename?: string,
    ): PlaybackSyncResponse {
      const playback: PlaybackState = {
        roomId: 'room',
        serverSessionId: id,
        positionSeconds: 0,
        isPlaying: false,
        revision,
        updatedAt: 1,
        mediaId: filename ?? null,
      }
      return {
        roomId: 'room',
        clientSentAt: Date.now(),
        serverTime: Date.now(),
        playback,
        mediaState: {
          roomId: 'room',
          serverSessionId: id,
          playbackRevision: revision,
          participants: [],
          media: filename
            ? {
                filename,
                mediaId: filename,
                mimeType: 'video/mp4',
                sizeBytes: 4,
                fingerprint: 'a'.repeat(64),
                durationSeconds: 5,
              }
            : null,
        },
        subtitleState: {
          roomId: 'room',
          revision,
          mediaId: playback.mediaId,
          participants: [],
          subtitle: null,
        },
      }
    }
    const onFocusModeChange = vi.fn()
    render(
      <LocalPlaybackRoom
        roomId="room"
        userId="member"
        socket={socket}
        room={room}
        onFocusModeChange={onFocusModeChange}
      />,
    )
    emit('playback:sync-response', snapshot(8, 'first', 'Current film'))
    emit('playback:sync-response', snapshot(6, 'first', 'Stale film'))
    expect(screen.getByRole('heading', { name: 'Current film' })).toBeTruthy()

    const ambientBtn = screen.getByRole('button', { name: 'Ambient light' })
    expect(ambientBtn).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(ambientBtn)
    expect(ambientBtn).toHaveAttribute('aria-pressed', 'false')
    expect(storage.get('afterhours.video.ambient')).toBe('off')

    const focusBtn = screen.getByRole('button', { name: 'Focus mode' })
    fireEvent.click(focusBtn)
    expect(focusBtn).toHaveAttribute('aria-pressed', 'true')
    expect(onFocusModeChange).toHaveBeenLastCalledWith(true)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(focusBtn).toHaveAttribute('aria-pressed', 'false')
    expect(onFocusModeChange).toHaveBeenLastCalledWith(false)

    const removed = snapshot(9, 'first')
    emit('media:state', removed.mediaState)
    emit('media:state', snapshot(8, 'first', 'Delayed selection').mediaState)
    emit('playback:sync-response', snapshot(8, 'first', 'Delayed sync'))
    expect(
      screen.getByRole('heading', { name: 'Choose a film to begin' }),
    ).toBeTruthy()
    emit('playback:state', removed.playback)
    emit('playback:sync-response', snapshot(10, 'first', 'Next film'))
    expect(screen.getByRole('heading', { name: 'Next film' })).toBeTruthy()
    emit('playback:sync-response', snapshot(0, 'replacement'))
    emit('playback:sync-response', snapshot(9, 'first', 'Retired film'))
    expect(screen.getByText(/room server restarted/i)).toBeTruthy()
    expect(
      screen.getByRole('heading', { name: 'Choose a film to begin' }),
    ).toBeTruthy()
  } finally {
    vi.unstubAllGlobals()
  }
})
