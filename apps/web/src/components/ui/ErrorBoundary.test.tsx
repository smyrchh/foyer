import { useEffect, useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import ErrorBoundary from './ErrorBoundary'

afterEach(() => vi.restoreAllMocks())

it('recovers only the failed player, leaves a sibling mounted and logs no error content', () => {
  // React development mode also writes a diagnostic for intentional throws.
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const disposed = vi.fn()
  function Transfers() {
    useEffect(
      () => () => {
        disposed()
      },
      [],
    )
    return <button>Pause transfer</button>
  }
  function Player() {
    const [broken, setBroken] = useState(false)
    if (broken) throw new TypeError('private-name.mp4 /room/secret#invite')
    return <button onClick={() => setBroken(true)}>Play</button>
  }
  render(
    <ErrorBoundary feature="Foyer">
      <Transfers />
      <ErrorBoundary feature="Video player">
        <Player />
      </ErrorBoundary>
    </ErrorBoundary>,
  )
  const peer = screen.getByText('Pause transfer')
  fireEvent.click(screen.getByText('Play'))
  expect(screen.getByRole('alert')).toHaveTextContent('Video player')
  expect(warning).toHaveBeenCalledWith('Foyer render failure', {
    feature: 'Video player',
    category: 'TypeError',
    retried: false,
  })
  expect(JSON.stringify(warning.mock.calls)).not.toMatch(
    /private-name|secret|invite/,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Retry Video player' }))
  expect(screen.getByText('Play')).toBeInTheDocument()
  expect(screen.getByText('Pause transfer')).toBe(peer)
  expect(disposed).not.toHaveBeenCalled()
})

it('offers a deliberate tab reload on repeated failure and resets on room change', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  function Broken(): never {
    throw Error('module failed')
  }
  const view = render(
    <ErrorBoundary key="first" feature="Music player">
      <Broken />
    </ErrorBoundary>,
  )
  expect(screen.queryByText('Reload tab')).toBeNull()
  fireEvent.click(screen.getByText('Retry'))
  expect(screen.getByText('Reload tab')).toBeVisible()
  view.rerender(
    <ErrorBoundary key="next" feature="Music player">
      New room
    </ErrorBoundary>,
  )
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText('New room')).toBeVisible()
})
