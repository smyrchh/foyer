import { expect, it } from 'vitest'
import { clientRateLimitKey, operationLimit } from './rate-limit.js'

it('expires individual operations while retaining the identity budget', () => {
  const allow = operationLimit(2)
  expect(allow('one', 0)).toBe(true)
  expect(allow('one', 5000)).toBe(true)
  expect(allow('one', 59999)).toBe(false)
  expect(allow('one', 60000)).toBe(true)
  expect(allow('one', 60001)).toBe(false)
})

it('uses only the Render Cloudflare client address in production', () => {
  expect(
    clientRateLimitKey(
      {
        'cf-connecting-ip': '203.0.113.9',
        'x-forwarded-for': '198.51.100.4, 203.0.113.9',
      },
      '10.0.0.8',
      true,
    ),
  ).toBe('ip:203.0.113.9')
  expect(
    clientRateLimitKey(
      { 'cf-connecting-ip': 'not-an-ip', 'x-forwarded-for': '198.51.100.5' },
      '10.0.0.8',
      true,
    ),
  ).toBe('peer:10.0.0.8')
  expect(
    clientRateLimitKey(
      { 'cf-connecting-ip': '203.0.113.9' },
      '127.0.0.1',
      false,
    ),
  ).toBe('peer:127.0.0.1')
})

it('bounds unique users and frees idle entries without evicting busy users', () => {
  const allow = operationLimit(2, 2)
  expect(allow('active', 0)).toBe(true)
  expect(allow('idle', 1)).toBe(true)
  expect(allow('active', 100)).toBe(true)
  expect(allow('new', 59999)).toBe(false)
  expect(allow('new', 60001)).toBe(true)
  expect(allow('active', 60001)).toBe(true)
  expect(allow('active', 60002)).toBe(false)
})
