import { describe, expect, it } from 'vitest'
import {
  localMediaSchema,
  mediaReadySchema,
  playbackCommandSchema,
  roomCreateSchema,
  roomIdSchema,
  subtitleReadySchema,
  subtitleSelectSchema,
  usernameSchema,
} from './index.js'

describe('shared validation primitives', () => {
  it('names new rooms without replacing an explicit room name', () => {
    const input = { username: 'Kai' }
    expect(roomCreateSchema.parse(input).name).toBe('Foyer')
    expect(
      roomCreateSchema.parse({ ...input, name: ' Movie night ' }).name,
    ).toBe('Movie night')
  })

  it('accepts UUID room identifiers and rejects other strings', () => {
    expect(
      roomIdSchema.safeParse('6ba7b810-9dad-11d1-80b4-00c04fd430c8').success,
    ).toBe(true)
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
    expect(
      localMediaSchema.safeParse({ ...media, fingerprint: 'path/to/file' })
        .success,
    ).toBe(false)
    expect(
      mediaReadySchema.safeParse({ roomId, mediaId, status: 'ready' }).success,
    ).toBe(true)
    expect(
      playbackCommandSchema.safeParse({
        roomId,
        mediaId,
        expectedRevision: 2,
        action: 'seek',
        positionSeconds: 10,
      }).success,
    ).toBe(true)
    expect(
      playbackCommandSchema.safeParse({
        roomId,
        mediaId,
        expectedRevision: 2,
        action: 'seek',
        positionSeconds: -1,
      }).success,
    ).toBe(false)
  })

  it('validates metadata-only subtitle selection and readiness payloads', () => {
    const roomId = '6ba7b810-9dad-11d1-80b4-00c04fd430c8'
    const mediaId = '6ba7b811-9dad-11d1-80b4-00c04fd430c8'
    const subtitleId = '6ba7b812-9dad-11d1-80b4-00c04fd430c8'
    const metadata = {
      subtitleId,
      filename: 'film.en.srt',
      format: 'srt',
      language: 'en',
      sizeBytes: 1024,
      fingerprint: 'a'.repeat(64),
    }
    expect(
      subtitleSelectSchema.safeParse({ roomId, mediaId, subtitle: metadata })
        .success,
    ).toBe(true)
    expect(
      subtitleSelectSchema.safeParse({
        roomId,
        mediaId,
        subtitle: { ...metadata, contents: 'secret' },
      }).success,
    ).toBe(false)
    expect(
      subtitleReadySchema.safeParse({
        roomId,
        subtitleId,
        revision: 1,
        status: 'ready',
      }).success,
    ).toBe(true)
    expect(
      subtitleReadySchema.safeParse({
        roomId,
        subtitleId,
        revision: 0,
        status: 'ready',
      }).success,
    ).toBe(false)
  })
})
