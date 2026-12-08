import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'
import type { MusicState, RoomSnapshot } from '@afterhours/contracts'
import type { RoomSocket } from '../../lib/room-socket'
import MusicPlayer from './MusicPlayer'

it('keeps one audio element across full and mini views and releases subscriptions on leave', async () => {
  const room: RoomSnapshot = {
    roomId: 'room',
    hostUserId: 'host',
    participants: [],
    maxParticipants: 3,
    status: 'open',
  }
  const state: MusicState = {
    ...room,
    serverSessionId: 'server',
    revision: 1,
    sequence: 1,
    trackId: 'entry',
    position: 0,
    updatedAt: 0,
    playing: false,
    ready: {},
    repeat: 'off',
    queue: [
      {
        id: 'entry',
        title: 'Night drive',
        album: '',
        artist: 'Guest',
        duration: 100,
        fingerprint: 'a'.repeat(64),
      },
    ],
  }
  const off = vi.fn()
  const socket = {
    connected: true,
    on: vi.fn(),
    off,
    timeout: () => ({
      emit: (
        event: string,
        _: unknown,
        cb: (err: null, result: unknown) => void,
      ) => {
        if (event === 'music:sync')
          cb(null, { ok: true, value: { state, serverTime: Date.now() } })
      },
    }),
  } as unknown as RoomSocket
  const pause = vi
    .spyOn(HTMLMediaElement.prototype, 'pause')
    .mockImplementation(() => {})
  const canvas = vi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue(null)
  const view = (compact: boolean) => (
    <MemoryRouter>
      <MusicPlayer
        socket={socket}
        room={room}
        connected
        userId="host"
        compact={compact}
      />
    </MemoryRouter>
  )
  try {
    const app = render(view(false))
    expect(await screen.findByText('Choose your matching copy')).toBeTruthy()
    expect(screen.getByLabelText('Play playback')).toBeDisabled()
    const el = app.container.querySelector('audio')
    app.rerender(view(true))
    await waitFor(() =>
      expect(screen.getByLabelText('Music mini-player')).toBeTruthy(),
    )
    expect(app.container.querySelector('audio')).toBe(el)
    app.unmount()
    expect(el?.isConnected).toBe(false)
    expect(off).toHaveBeenCalledWith('music:state', expect.any(Function))
  } finally {
    pause.mockRestore()
    canvas.mockRestore()
  }
})
