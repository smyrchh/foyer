import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { MediaTimeline } from './Controls'

function timeline() {
  const props = {
    position: 3.247,
    duration: 360,
    onSeek: vi.fn(),
    onSeekStart: vi.fn(),
    onSeekCancel: vi.fn(),
  }
  const { rerender } = render(<MediaTimeline {...props} />)
  const slider = screen.getByRole('slider', { name: 'Seek playback' })
  return { props, slider, rerender }
}

it('a late native change cannot reopen a committed drag', () => {
  const { props, slider, rerender } = timeline()
  fireEvent.pointerDown(slider)
  fireEvent.input(slider, { target: { value: '128.6' } })
  rerender(<MediaTimeline {...props} position={3.55} />)
  fireEvent.pointerUp(slider)
  fireEvent.lostPointerCapture(slider)
  fireEvent.change(slider, { target: { value: '3.6' } })
  expect(props.onSeekStart).toHaveBeenCalledTimes(1)
  expect(props.onSeek).toHaveBeenCalledTimes(1)
  expect(props.onSeek).toHaveBeenCalledWith(128.6)
  expect(props.onSeekCancel).not.toHaveBeenCalled()
  rerender(<MediaTimeline {...props} position={129} />)
  expect(slider).toHaveValue('129')
})

it('coalesces keyboard steps and commits input without a gesture immediately', () => {
  const { props, slider } = timeline()
  const key = { key: 'ArrowRight' }
  for (const value of ['3.3', '3.4']) {
    fireEvent.keyDown(slider, key)
    fireEvent.input(slider, { target: { value } })
  }
  expect(props.onSeek).not.toHaveBeenCalled()
  fireEvent.keyUp(slider, key)
  expect(props.onSeek).toHaveBeenCalledTimes(1)
  expect(props.onSeek).toHaveBeenCalledWith(3.4)
  fireEvent.input(slider, { target: { value: '33' } })
  expect(props.onSeek).toHaveBeenLastCalledWith(33)
  expect(props.onSeekStart).toHaveBeenCalledTimes(1)
})

it('cancels a lost drag once and follows the room again', () => {
  const { props, slider, rerender } = timeline()
  fireEvent.pointerDown(slider)
  fireEvent.input(slider, { target: { value: '121' } })
  fireEvent.pointerCancel(slider)
  fireEvent.lostPointerCapture(slider)
  fireEvent.blur(slider)
  expect(props.onSeekCancel).toHaveBeenCalledTimes(1)
  expect(props.onSeek).not.toHaveBeenCalled()
  rerender(<MediaTimeline {...props} position={4} />)
  expect(slider).toHaveValue('4')
})

it('abandons the edit when seek permission changes before release', () => {
  const { props, slider, rerender } = timeline()
  fireEvent.pointerDown(slider)
  fireEvent.input(slider, { target: { value: '123' } })
  rerender(<MediaTimeline {...props} disabled />)
  rerender(<MediaTimeline {...props} position={5} />)
  fireEvent.pointerUp(slider)
  expect(props.onSeekCancel).toHaveBeenCalledTimes(1)
  expect(props.onSeek).not.toHaveBeenCalled()
  expect(slider).toHaveValue('5')
})
