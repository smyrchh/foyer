import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import App from './App'

describe('room entry experience', () => {
  it('renders name, create, and invitation controls', async () => {
    render(<App />)
    expect(
      await screen.findByRole('heading', {
        name: /afterhours/i,
      }),
    ).toBeTruthy()
    expect(screen.getByLabelText(/your name/i)).toBeTruthy()
    expect(screen.getByRole('button', { name: /create room/i })).toBeTruthy()
    expect(screen.getByLabelText(/room id or invite link/i)).toBeTruthy()
  })

  it('lets the companion be disabled', () => {
    render(<App />)
    const toggle = screen.getByRole('button', { name: 'Cat on' })
    fireEvent.click(toggle)
    expect(screen.getByRole('button', { name: 'Cat off' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
  })
})
