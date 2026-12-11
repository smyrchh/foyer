import { describe, expect, it } from 'vitest'
import { Blob as NodeBlob } from 'node:buffer'
import { inspectMatroska } from './matroska'

describe('bounded Matroska inspection', () => {
  it('identifies subtitle and video streams without reading a large payload', async () => {
    // Empty EBML header, unknown-size Segment, Tracks with VP8 and UTF8 subtitles.
    const codec = (value: string) => [
      0x86,
      0x80 + value.length,
      ...Array.from(value).map((c) => c.charCodeAt(0)),
    ]
    const entry = (type: number, name: string) => {
      const data = [0x83, 0x81, type, ...codec(name)]
      return [0xae, 0x80 + data.length, ...data]
    }
    const tracks = [...entry(1, 'V_VP8'), ...entry(17, 'S_TEXT/UTF8')]
    const bytes = new Uint8Array([
      0x1a,
      0x45,
      0xdf,
      0xa3,
      0x80,
      0x18,
      0x53,
      0x80,
      0x67,
      0xff,
      0x16,
      0x54,
      0xae,
      0x6b,
      0x80 + tracks.length,
      ...tracks,
    ])
    let total = 0
    const huge = {
      size: 8 * 1024 ** 3,
      slice(start: number, end: number) {
        total += end - start
        expect(end - start).toBeLessThanOrEqual(256)
        return new NodeBlob([bytes.slice(start, end)])
      },
    } as unknown as Blob
    expect(await inspectMatroska(huge, new AbortController().signal)).toEqual([
      { type: 'video', codec: 'V_VP8' },
      { type: 'subtitle', codec: 'S_TEXT/UTF8' },
    ])
    expect(total).toBeLessThan(1024)
  })
  it('rejects corrupt headers and cancels before reading', async () => {
    const file = new NodeBlob(['broken']) as unknown as Blob
    await expect(
      inspectMatroska(file, new AbortController().signal),
    ).rejects.toThrow()
    const abort = new AbortController()
    abort.abort()
    await expect(inspectMatroska(file, abort.signal)).rejects.toMatchObject({
      name: 'AbortError',
    })
  })
})
