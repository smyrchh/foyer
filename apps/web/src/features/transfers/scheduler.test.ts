import { afterEach, expect, it, vi } from 'vitest'
import { Scheduler } from './scheduler'
import { limits } from './limits'
import { Task } from './task'
import type { Manifest } from './manifest'
import type { Disk } from './disk'
import type { Upload } from './flow'

afterEach(() => {
  vi.useRealTimers()
})
it('services runnable uploads fairly without polling a blocked peer', () => {
  vi.useFakeTimers()
  const scheduler = new Scheduler()
  const order: string[] = []
  let buffered = limits.high
  const pump = (name: string) => ({
    step: () => {
      if (order.length >= 6) return false
      order.push(name)
      return true
    },
    buffered: () => (name === 'slow' ? buffered : 0),
    failed: vi.fn(),
  })
  const slow = pump('slow')
  scheduler.add(slow)
  scheduler.add(pump('a'))
  scheduler.add(pump('b'))
  vi.runAllTimers()
  expect(order).toEqual(['a', 'b', 'a', 'b', 'a', 'b'])
  order.length = 0
  buffered = 0
  scheduler.wake()
  vi.runAllTimers()
  expect(order).toEqual(['slow', 'a', 'b', 'slow', 'a', 'b'])
  scheduler.remove(slow)
  scheduler.wake()
  scheduler.close()
  expect(vi.getTimerCount()).toBe(0)
})

it('invalidates pending callbacks and releases hashing and flow resources exactly once', () => {
  const task = new Task({} as Manifest, 'transferring')
  const stop = vi.fn(),
    release = vi.fn()
  task.disk = { stop } as unknown as Disk
  task.flow = { stop: release } as unknown as Upload
  const original = task.generation
  task.stop()
  task.stop()
  expect(stop).toHaveBeenCalledOnce()
  expect(release).toHaveBeenCalledOnce()
  expect(task.generation).not.toBe(original)
  expect(task.flow).toBeUndefined()
  expect(task.disk).toBeUndefined()
})

it('checks blocked pumps on a missed drain without polling or reviving a cancelled upload', () => {
  vi.useFakeTimers()
  const scheduler = new Scheduler()
  let buffered = limits.high
  const pump = {
    buffered: () => buffered,
    step: vi.fn(() => false),
    failed: vi.fn(),
  }
  scheduler.add(pump)
  vi.runAllTimers()
  scheduler.checkDrain()
  expect(vi.getTimerCount()).toBe(0)
  expect(pump.step).not.toHaveBeenCalled()
  buffered = 0
  scheduler.checkDrain()
  scheduler.checkDrain()
  vi.runAllTimers()
  expect(pump.step).toHaveBeenCalledOnce()
  buffered = limits.high
  scheduler.wake()
  vi.runAllTimers()
  scheduler.remove(pump)
  buffered = 0
  scheduler.checkDrain()
  expect(vi.getTimerCount()).toBe(0)
  scheduler.close()
})
