import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import AppBackground from './AppBackground'

describe('AppBackground', () => {
  it('renders distinct profile containers and fallback cleanly when WebGL2 is unavailable', () => {
    const { container, rerender } = render(<AppBackground profile="landing" />)
    expect(container.firstChild).toHaveClass('environment-landing')
    expect(container.querySelector('.pixel-blast-canvas')).toBeTruthy()

    rerender(<AppBackground profile="room" />)
    expect(container.firstChild).toHaveClass('environment-room')

    rerender(<AppBackground profile="music" />)
    expect(container.firstChild).toHaveClass('environment-music')

    rerender(<AppBackground profile="video" paused />)
    expect(container.firstChild).toHaveClass('environment-video')
  })
})
