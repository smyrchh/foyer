import { it, expect, vi } from 'vitest'
import { Rate } from './state'
it('waits for sustained progress and suppresses ETA after a stall or restart', () => {
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
  try {
    const rate = new Rate()
    for (let n = 1; n <= 4; n++) {
      now += 500
      rate.sample(n * 512)
      expect(rate.settled).toBe(n === 4)
    }
    expect(rate.speed).toBe(1024)
    now += 500
    rate.sample(2048)
    expect(rate.settled).toBe(false)
    rate.reset(2048)
    expect(rate.speed).toBe(0)
  } finally {
    clock.mockRestore()
  }
})
