import { describe, it, expect } from 'vitest'
import { admission, thresholds } from './admission'

const source = {
  bytes: 50,
  size: 1000,
  duration: 100,
  remaining: 100,
  ahead: 30,
  decode: true,
  speed: 15,
  settled: true,
  completed: false,
}
describe('Progressive playback admission', () => {
  it('needs the verified minimum, a decoder and a contiguous timeline', () => {
    expect(admission(source).ready).toBe(true)
    for (const change of [
      { bytes: 49 },
      { decode: false },
      { ahead: 29.9 },
      { bytes: 1000, ahead: 0 },
    ])
      expect(admission({ ...source, ...change }).ready).toBe(false)
  })
  it('adapts to marginal, stalled and insufficient measured throughput', () => {
    expect(admission({ ...source, speed: 11 }).target).toBe(45)
    expect(admission({ ...source, speed: 0 }).eta).toBeUndefined()
    expect(admission({ ...source, speed: 9 }).slow).toBe(true)
    expect(admission({ ...source, speed: 8, ahead: 60 }).ready).toBe(true)
  })
  it('caps startup for large files and does not strand short clips or the end', () => {
    expect(
      admission({
        ...source,
        size: 10 * 1024 ** 3,
        bytes: thresholds.cap,
        speed: 1e9,
      }).ready,
    ).toBe(true)
    expect(
      admission({ ...source, duration: 4, remaining: 4, ahead: 3.9 }).ready,
    ).toBe(true)
    expect(admission({ ...source, remaining: 1.5, ahead: 1.4 }).ready).toBe(
      true,
    )
    expect(
      admission({ ...source, bytes: 1000, completed: true, ahead: 1 }).ready,
    ).toBe(true)
  })
})
