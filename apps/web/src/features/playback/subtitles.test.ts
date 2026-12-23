import { describe, expect, it, vi } from 'vitest'
import { webcrypto } from 'node:crypto'
import {
  MAX_SUBTITLE_FILE_BYTES,
  SubtitleFileError,
  clampSubtitleOffset,
  parseSrt,
  parseVtt,
  prepareSubtitleFile,
  serializeWebVtt,
  subtitleMatches,
  subtitleMismatchReason,
} from './subtitles'

describe('subtitle parsing and preparation', () => {
  it('parses SRT with a BOM and preserves multiline cue text', () => {
    expect(
      parseSrt(
        '\uFEFF1\r\n00:00:01,000 --> 00:00:02,250\r\nFirst line\r\nSecond line',
      ),
    ).toEqual([
      { startSeconds: 1, endSeconds: 2.25, text: 'First line\nSecond line' },
    ])
  })

  it('parses WebVTT cues and ignores cue settings', () => {
    expect(
      parseVtt('WEBVTT\n\n00:01.000 --> 00:02.000 position:50%\nHello'),
    ).toEqual([{ startSeconds: 1, endSeconds: 2, text: 'Hello' }])
  })

  it('converts cues to safe WebVTT and applies the local offset', () => {
    expect(
      serializeWebVtt(
        [{ startSeconds: 2, endSeconds: 3, text: '<b>hello</b> & goodbye' }],
        -1,
      ),
    ).toContain(
      '00:00:01.000 --> 00:00:02.000\n&lt;b&gt;hello&lt;/b&gt; &amp; goodbye',
    )
  })

  it('rejects malformed timestamps, reversed cues and unordered cues', () => {
    expect(() => parseSrt('1\n00:60:00,000 --> 00:60:01,000\nBad')).toThrow(
      SubtitleFileError,
    )
    expect(() =>
      parseVtt('WEBVTT\n\n00:02.000 --> 00:01.000\nBackwards'),
    ).toThrow('must end after it starts')
    expect(() =>
      parseSrt(
        '1\n00:02:00,000 --> 00:02:01,000\nLater\n\n2\n00:01:00,000 --> 00:01:01,000\nEarlier',
      ),
    ).toThrow('ordered by start time')
  })

  it('rejects invalid VTT headers and empty input', () => {
    expect(() => parseVtt('Not WebVTT')).toThrow('WEBVTT header')
    expect(() => parseSrt('\uFEFF  \n')).toThrow('empty')
  })

  it('distinguishes unsupported formats and inaccessible files from encoding errors', async () => {
    await expect(
      prepareSubtitleFile(new File(['x'], 'track.ass')),
    ).rejects.toThrow('Unsupported subtitle format')
    const file = new File(['x'], 'track.vtt')
    Object.defineProperty(file, 'arrayBuffer', {
      value: async () => {
        throw new Error('path')
      },
    })
    await expect(prepareSubtitleFile(file)).rejects.toThrow('Cannot read')
  })

  it('rejects oversized subtitle files before reading them', async () => {
    const file = new File(
      ['x'.repeat(MAX_SUBTITLE_FILE_BYTES + 1)],
      'large.srt',
    )
    await expect(prepareSubtitleFile(file)).rejects.toThrow('1 MB or smaller')
  })

  it('rejects empty and invalid UTF-8 files and fingerprints the complete file', async () => {
    vi.stubGlobal('crypto', webcrypto)
    await expect(
      prepareSubtitleFile(new File([], 'empty.srt')),
    ).rejects.toThrow('empty')
    await expect(
      prepareSubtitleFile(new File([new Uint8Array([0xff])], 'invalid.srt')),
    ).rejects.toThrow('valid UTF-8')

    const contents = '1\n00:00:01,000 --> 00:00:02,000\nHello'
    const file = new File([contents], 'movie.en.srt')
    const prepared = await prepareSubtitleFile(file)
    const digest = await webcrypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(contents),
    )
    const expected = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('')
    expect(prepared.fingerprint).toBe(expected)
    expect(prepared.language).toBe('en')
  })

  it('validates fingerprints by format, size and full digest', () => {
    const base = { format: 'srt' as const, sizeBytes: 20, fingerprint: 'abc' }
    expect(subtitleMismatchReason(base, { ...base, format: 'vtt' })).toContain(
      'formats',
    )
    expect(subtitleMismatchReason(base, { ...base, sizeBytes: 30 })).toContain(
      'sizes',
    )
    expect(
      subtitleMismatchReason(base, { ...base, fingerprint: 'xyz' }),
    ).toContain('contents')
    expect(subtitleMatches(base, base)).toBe(true)
    expect(subtitleMatches(base, { ...base, format: 'vtt' })).toBe(false)
    expect(subtitleMatches(base, { ...base, sizeBytes: 21 })).toBe(false)
    expect(subtitleMatches(base, { ...base, fingerprint: 'def' })).toBe(false)
  })

  it('clamps participant offsets to quarter seconds in the allowed range', () => {
    expect(clampSubtitleOffset(0.13)).toBe(0.25)
    expect(clampSubtitleOffset(11)).toBe(10)
    expect(clampSubtitleOffset(-11)).toBe(-10)
    expect(clampSubtitleOffset(Number.NaN)).toBe(0)
  })
})
