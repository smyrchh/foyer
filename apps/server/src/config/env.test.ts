import { describe, expect, it } from 'vitest'
import { parseServerEnvironment, resolveWebOrigins } from './env.js'

describe('Socket.IO web origin configuration', () => {
  it('allows both standard loopback hostnames during local development', () => {
    expect(resolveWebOrigins('http://localhost:5173', 'development')).toEqual([
      'http://localhost:5173',
      'http://127.0.0.1:5173',
    ])
  })

  it('keeps production origins limited to explicit configuration', () => {
    expect(
      resolveWebOrigins('https://watch.example.test', 'production'),
    ).toEqual(['https://watch.example.test'])
  })

  it('requires an explicit HTTPS frontend origin in production', () => {
    expect(() => resolveWebOrigins(undefined, 'production')).toThrow(
      'WEB_ORIGIN must be configured in production',
    )
    expect(() =>
      resolveWebOrigins('http://watch.example.test', 'production'),
    ).toThrow(
      'WEB_ORIGIN must contain HTTPS origins without paths in production',
    )
  })

  it('validates the hosting port and exposes a wildcard bind host', () => {
    expect(parseServerEnvironment({ PORT: '10000' }).port).toBe(10000)
    expect(parseServerEnvironment({ NODE_ENV: 'test' }).host).toBe('127.0.0.1')
    expect(parseServerEnvironment({ PORT: '10000' }).host).toBe('0.0.0.0')
    expect(() => parseServerEnvironment({ PORT: 'invalid' })).toThrow(
      'PORT must be an integer between 1 and 65535',
    )
    expect(() =>
      parseServerEnvironment({
        NODE_ENV: 'production',
        WEB_ORIGIN: 'https://watch.example.test',
      }),
    ).toThrow('PORT must be provided in production')
  })

  it('rejects non-HTTPS Supabase URLs in production', () => {
    expect(() =>
      parseServerEnvironment({
        NODE_ENV: 'production',
        PORT: '10000',
        WEB_ORIGIN: 'https://watch.example.test',
        SUPABASE_URL: 'http://supabase.example.test',
      }),
    ).toThrow('SUPABASE_URL must use HTTPS in production')
  })
})
