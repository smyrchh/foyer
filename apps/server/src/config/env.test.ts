import { describe, expect, it } from 'vitest'
import { resolveWebOrigins } from './env.js'

describe('Socket.IO web origin configuration', () => {
  it('allows both standard loopback hostnames during local development', () => {
    expect(resolveWebOrigins('http://localhost:5173', 'development')).toEqual([
      'http://localhost:5173',
      'http://127.0.0.1:5173',
    ])
  })

  it('keeps production origins limited to explicit configuration', () => {
    expect(resolveWebOrigins('https://watch.example.test', 'production')).toEqual([
      'https://watch.example.test',
    ])
  })
})
