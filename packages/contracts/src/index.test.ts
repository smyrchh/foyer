import { describe, expect, it } from 'vitest'
import {
  localMediaSchema,
  mediaReadySchema,
  playbackCommandSchema,
  roomIdSchema,
  usernameSchema,
} from './index.js'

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

  it('validates sampled local media metadata and authoritative event commands', () => {
    const roomId = '6ba7b810-9dad-11d1-80b4-00c04fd430c8'
    const mediaId = '6ba7b811-9dad-11d1-80b4-00c04fd430c8'
    const media = {
      filename: 'film.mp4',
      sizeBytes: 100,
      mimeType: 'video/mp4',
      durationSeconds: 90,
      fingerprint: 'a'.repeat(64),
    }
    expect(localMediaSchema.safeParse(media).success).toBe(true)
    expect(localMediaSchema.safeParse({ ...media, fingerprint: 'path/to/file' }).success).toBe(false)
    expect(mediaReadySchema.safeParse({ roomId, mediaId, status: 'ready' }).success).toBe(true)
    expect(playbackCommandSchema.safeParse({ roomId, mediaId, expectedRevision: 2, action: 'seek', positionSeconds: 10 }).success).toBe(true)
    expect(playbackCommandSchema.safeParse({ roomId, mediaId, expectedRevision: 2, action: 'seek', positionSeconds: -1 }).success).toBe(false)
  })
})
