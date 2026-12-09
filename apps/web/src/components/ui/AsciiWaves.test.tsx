import { render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import AsciiWaves from './AsciiWaves'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('draws decoratively and stops its animation after unmounting', () => {
  vi.useFakeTimers()
  vi.stubGlobal('CanvasRenderingContext2D', function CanvasContext() {})
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
  const context = {
    clearRect: vi.fn(),
    fillText: vi.fn(),
    font: '',
    textBaseline: '',
    fillStyle: '',
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  )
  vi.spyOn(
    HTMLCanvasElement.prototype,
    'getBoundingClientRect',
  ).mockReturnValue({ width: 300, height: 200, left: 0, top: 0 } as DOMRect)
  const view = render(<AsciiWaves />)
  expect(context.fillText).toHaveBeenCalled()
  expect(view.container.firstChild).toHaveAttribute('aria-hidden', 'true')
  vi.advanceTimersByTime(300)
  view.unmount()
  const count = context.fillText.mock.calls.length
  vi.advanceTimersByTime(500)
  expect(context.fillText).toHaveBeenCalledTimes(count)
})

it('keeps a still rendering when reduced motion is requested', () => {
  vi.useFakeTimers()
  vi.stubGlobal('CanvasRenderingContext2D', function CanvasContext() {})
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
  const context = {
    clearRect: vi.fn(),
    fillText: vi.fn(),
    font: '',
    textBaseline: '',
    fillStyle: '',
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  )
  vi.spyOn(
    HTMLCanvasElement.prototype,
    'getBoundingClientRect',
  ).mockReturnValue({ width: 300, height: 200, left: 0, top: 0 } as DOMRect)
  render(<AsciiWaves />)
  const count = context.fillText.mock.calls.length
  vi.advanceTimersByTime(500)
  expect(context.fillText).toHaveBeenCalledTimes(count)
})
