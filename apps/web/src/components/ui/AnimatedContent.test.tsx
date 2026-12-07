import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import AnimatedContent from './AnimatedContent'

describe('AnimatedContent', () => {
  const originalMatchMedia = window.matchMedia
  afterEach(() => {
    vi.restoreAllMocks()
    if (originalMatchMedia) {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: originalMatchMedia,
      })
    } else {
      Reflect.deleteProperty(window, 'matchMedia')
    }
  })

  it('shows content without motion when reduced motion is preferred', async () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (media: string) => ({
        matches: media.includes('prefers-reduced-motion'),
        media,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(() => true),
      }),
    })
    const onComplete = vi.fn()
    render(
      <AnimatedContent onComplete={onComplete}>
        <h2>Accessible content</h2>
      </AnimatedContent>,
    )
    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Accessible content' }),
      ).toBeVisible()
      expect(onComplete).toHaveBeenCalledOnce()
    })
  })
})
