import { act, renderHook } from '@testing-library/react'
import { it, expect, vi } from 'vitest'
import type { RoomSocket } from '../../lib/room-socket'
import { useManualSync } from './useManualSync'

it('coalesces manual requests and ignores unrelated replies, then releases the lock on timeout and disconnect', () => {
  vi.useFakeTimers()
  try {
    const emit = vi.fn()
    const on = vi.fn()
    const socket = {
      connected: true,
      emit,
      on,
      off: vi.fn(),
    } as unknown as RoomSocket
    const { result, unmount } = renderHook(() => useManualSync(socket, 'room'))
    act(() => {
      result.current.request()
      result.current.request()
    })
    expect(emit).toHaveBeenCalledTimes(1)
    expect(emit.mock.calls[0][0]).toBe('playback:sync')
    const stamp = emit.mock.calls[0][1].clientSentAt
    act(() => result.current.accepted(stamp - 1))
    expect(result.current.awaitingDecoder).toBe(false)
    act(() => vi.advanceTimersByTime(8100))
    expect(result.current.busy).toBe(false)
    expect(result.current.feedback).toContain('No current room response')
    act(() => result.current.request())
    act(() => result.current.accepted(emit.mock.calls[1][1].clientSentAt))
    expect(result.current.awaitingDecoder).toBe(true)
    act(() => on.mock.calls[0][1]())
    expect(result.current.busy).toBe(false)
    expect(result.current.feedback).toContain('Connection lost')
    unmount()
    expect(socket.off).toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})
