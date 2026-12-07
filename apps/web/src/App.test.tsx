import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import App from './App'

describe('room entry experience', () => {
  it('renders name, create, and invitation controls', async () => {
    render(<App />)
    expect(
      await screen.findByRole('heading', {
        name: /same movie. different places./i,
      }),
    ).toBeTruthy()
    expect(screen.getByLabelText(/your name/i)).toBeTruthy()
    expect(
      screen.getByRole('button', { name: /create a private room/i }),
    ).toBeTruthy()
    expect(screen.getByLabelText(/room id or invite link/i)).toBeTruthy()
  })

  it('opens and closes the responsive navigation accessibly', () => {
    render(<App />)
    const toggle = screen.getByRole('button', { name: 'Open navigation' })
    fireEvent.click(toggle)
    expect(
      screen
        .getByRole('button', { name: 'Close navigation' })
        .getAttribute('aria-expanded'),
    ).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Close navigation' }))
    expect(
      screen
        .getByRole('button', { name: 'Open navigation' })
        .getAttribute('aria-expanded'),
    ).toBe('false')
  })
})
