import { fireEvent, render, screen, act } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import RoomCat from './RoomCat'

beforeEach(() => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  })
  vi.stubGlobal('PointerEvent', MouseEvent)
  HTMLElement.prototype.setPointerCapture = vi.fn()
  HTMLElement.prototype.hasPointerCapture = () => false
  HTMLElement.prototype.releasePointerCapture = vi.fn()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('distinguishes petting from dragging and saves a clamped position', () => {
  render(<RoomCat />)
  const cat = screen.getByRole('button', { name: 'Pet or drag the cat' })
  fireEvent.pointerDown(cat, { button: 0, clientX: 500, clientY: 400 })
  fireEvent.pointerUp(cat, { clientX: 500, clientY: 400 })
  expect(cat).toHaveClass('happy')

  fireEvent.pointerDown(cat, { button: 0, clientX: 500, clientY: 400 })
  fireEvent.pointerMove(cat, { clientX: -2000, clientY: -2000 })
  expect(cat).toHaveClass('held')
  fireEvent.pointerUp(cat)
  expect(cat).not.toHaveClass('happy')
  expect(JSON.parse(localStorage.getItem('afterhours.cat.position')!)).toEqual({
    x: 8,
    y: 8,
  })
})

it('enters happy purring state when stroked or held without dragging', () => {
  vi.useFakeTimers()
  render(<RoomCat />)
  const cat = screen.getByRole('button', { name: 'Pet or drag the cat' })

  fireEvent.pointerDown(cat, { button: 0, clientX: 200, clientY: 200 })
  act(() => {
    vi.advanceTimersByTime(300)
  })
  expect(cat).toHaveClass('happy')
  fireEvent.pointerUp(cat, { clientX: 200, clientY: 200 })

  // Stroke while not dragging
  fireEvent.pointerMove(cat, { movementX: 6, movementY: 2 })
  expect(cat).toHaveClass('happy')
})

it('supports keyboard positioning and toggles the actual companion', () => {
  render(<RoomCat />)
  const cat = screen.getByRole('button', { name: 'Pet or drag the cat' })
  fireEvent.keyDown(cat, { key: 'ArrowLeft' })
  expect(localStorage.getItem('afterhours.cat.position')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Cat on' }))
  expect(
    screen.queryByRole('button', { name: 'Pet or drag the cat' }),
  ).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Cat off' }))
  expect(
    screen.getByRole('button', { name: 'Pet or drag the cat' }),
  ).toBeVisible()
})
