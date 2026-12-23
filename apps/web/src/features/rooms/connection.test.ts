import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RoomSocket } from '../../lib/room-socket'
import {
  scheduleRateLimitReconnect,
  socketRateLimitRetryMs,
} from './connection'

describe('rate limited socket recovery', () => {
  afterEach(() => vi.useRealTimers())

  it('retries after the server rate-limit window and avoids reconnecting an open socket', () => {
    vi.useFakeTimers()
    const state = {
      connected: false,
      connect: vi.fn(),
    }
    const socket = state as unknown as RoomSocket
    const onRetry = vi.fn()

    scheduleRateLimitReconnect(socket, onRetry)
    vi.advanceTimersByTime(socketRateLimitRetryMs - 1)
    expect(socket.connect).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(socket.connect).toHaveBeenCalledTimes(1)
    expect(onRetry).toHaveBeenCalledTimes(1)

    state.connected = true
    scheduleRateLimitReconnect(socket)
    vi.advanceTimersByTime(socketRateLimitRetryMs)
    expect(socket.connect).toHaveBeenCalledTimes(1)
  })
})
