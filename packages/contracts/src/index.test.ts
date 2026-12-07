import { describe, expect, it } from 'vitest'
import { roomIdSchema, usernameSchema } from './index.js'

describe('shared validation primitives', () => {
  it('accepts UUID room identifiers and rejects other strings', () => {
    expect(roomIdSchema.safeParse('6ba7b810-9dad-11d1-80b4-00c04fd430c8').success).toBe(true)
    expect(roomIdSchema.safeParse('room-one').success).toBe(false)
  })

  it('trims usernames and enforces a non-empty maximum length', () => {
    expect(usernameSchema.parse('  Ada  ')).toBe('Ada')
    expect(usernameSchema.safeParse('   ').success).toBe(false)
    expect(usernameSchema.safeParse('a'.repeat(33)).success).toBe(false)
  })
})
