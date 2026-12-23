import { describe, expect, it } from 'vitest'
import type { RoomMediaMetadata } from '@foyer/contracts'
import {
  fingerprintFile,
  mediaMatches,
  mismatchReason,
  supportedVideoMime,
} from './media'

const host: RoomMediaMetadata = {
  mediaId: '6ba7b810-9dad-11d1-80b4-00c04fd430c8',
  filename: 'movie.mp4',
  sizeBytes: 100,
  mimeType: 'video/mp4',
  durationSeconds: 90,
  fingerprint: 'a'.repeat(64),
}

describe('local media utilities', () => {
  it('recognizes MP4/WebM from MIME or extension when browser MIME hints are missing', () => {
    expect(supportedVideoMime(new File(['x'], 'clip.webm'))).toBe('video/webm')
    expect(supportedVideoMime(new File(['x'], 'clip.mp4'))).toBe('video/mp4')
    expect(
      supportedVideoMime(
        new File(['x'], 'clip.mp4', { type: 'application/octet-stream' }),
      ),
    ).toBe('video/mp4')
    expect(supportedVideoMime(new File(['x'], 'clip.avi'))).toBe(null)
  })

  it('matches by size, sampled content, media type and close duration', () => {
    const matching = {
      filename: 'renamed-copy.mp4',
      sizeBytes: 100,
      mimeType: 'video/mp4' as const,
      durationSeconds: 90.3,
      fingerprint: 'a'.repeat(64),
    }
    expect(mediaMatches(matching, host)).toBe(true)
    expect(
      mediaMatches({ ...matching, fingerprint: 'b'.repeat(64) }, host),
    ).toBe(false)
    expect(mediaMatches({ ...matching, durationSeconds: 92 }, host)).toBe(false)
  })

  it('distinguishes mismatched size, format, fingerprint and duration', () => {
    expect(mismatchReason({ ...host, sizeBytes: 12 }, host)).toContain('sizes')
    expect(mismatchReason({ ...host, mimeType: 'video/webm' }, host)).toContain(
      'formats',
    )
    expect(
      mismatchReason({ ...host, fingerprint: 'b'.repeat(64) }, host),
    ).toContain('contents')
    expect(mismatchReason({ ...host, durationSeconds: 92 }, host)).toContain(
      'durations',
    )
  })

  it('hashes only the first and last sample chunks plus file size', async () => {
    const content = new Uint8Array(200_000)
    content.fill(5)
    const file = new File([content], 'large.webm')
    const first = await fingerprintFile(file)
    content.fill(9)
    const changed = new File([content], 'large.webm')
    const second = await fingerprintFile(changed)
    expect(first).toMatch(/^[a-f0-9]{64}$/)
    expect(first).not.toBe(second)
  })
})
