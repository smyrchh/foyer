import { expect, it } from 'vitest'
import { operationLimit } from './rate-limit.js'

it('expires individual operations while retaining the identity budget', () => {
  const allow = operationLimit(2)
  expect(allow('one', 0)).toBe(true)
  expect(allow('one', 5000)).toBe(true)
  expect(allow('one', 59999)).toBe(false)
  expect(allow('one', 60000)).toBe(true)
  expect(allow('one', 60001)).toBe(false)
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
