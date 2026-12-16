import { describe, it, expect, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import { Blob as NodeBlob } from 'node:buffer'
import { inspectMatroska, extractText } from '../matroska'
import { planOutput, selectedAudio, type Inspection, type Probes } from './plan'
import { BufferQueue, bufferedEnd, update } from './stream'
import { startOffset } from './messages'

const base = {
  language: 'eng',
  name: null,
  default: true,
  ticksPerSecond: 1000,
  decodable: true,
}
const movie: Inspection = {
  duration: 70,
  container: 'mkv',
  primaryVideo: 1,
  primaryAudio: 2,
  captions: [],
  video: [
    {
      ...base,
      id: 1,
      width: 320,
      height: 180,
      fps: 24,
      codec: 'avc',
      parameter: 'avc1.42e01e',
    },
  ],
  audio: [
    {
      ...base,
      id: 2,
      channels: 2,
      sampleRate: 48000,
      codec: 'aac',
      parameter: 'mp4a.40.2',
    },
    {
      ...base,
      id: 3,
      channels: 1,
      sampleRate: 48000,
      codec: 'ac3',
      parameter: 'ac-3',
      decodable: false,
    },
  ],
}
const probes: Probes = {
  native: () => false,
  mse: (m) => m.startsWith('video/mp4') && !m.includes('ac-3'),
  videoEncoder: async () => true,
  audioEncoder: async () => true,
}

describe('local playback decisions', () => {
  it('prefers native playback even without usable WebCodecs', async () => {
    await expect(
      planOutput(movie, {
        ...probes,
        native: () => true,
        mse: () => false,
        videoEncoder: async () => false,
      }),
    ).resolves.toBe('direct')
  })
  it('copies both streams without probing encoders when the container alone is incompatible', async () => {
    const encoder = vi.fn()
    await expect(
      planOutput(movie, {
        ...probes,
        videoEncoder: encoder,
        audioEncoder: encoder,
      }),
    ).resolves.toMatchObject({ format: 'mp4', video: 'copy', audio: 'copy' })
    expect(encoder).not.toHaveBeenCalled()
  })
  it('plans only the selected audio encoder, falling back to Opus if AAC encoding is missing', async () => {
    await expect(
      planOutput(
        movie,
        { ...probes, audioEncoder: async (c) => c === 'opus' },
        3,
      ),
    ).resolves.toMatchObject({
      video: 'copy',
      audio: 'opus',
      audioId: 3,
      ac3: true,
    })
    expect(() => selectedAudio(movie, 8)).toThrow('no longer exists')
  })
  it('preserves AAC when only video needs conversion', async () => {
    await expect(
      planOutput(
        {
          ...movie,
          video: [{ ...movie.video[0], codec: 'vp8', parameter: 'vp8' }],
        },
        { ...probes, mse: (m) => m.includes('avc1') },
      ),
    ).resolves.toMatchObject({ video: 'avc', audio: 'copy' })
  })
  it('reports undecodable video without fabricating compatibility', async () => {
    const source = {
      ...movie,
      video: [
        {
          ...movie.video[0],
          codec: 'V_MPEG2',
          parameter: null,
          decodable: false,
        },
      ],
    }
    await expect(planOutput(source, probes)).rejects.toThrow(
      'No video decoder for V_MPEG2',
    )
  })
  it('does not drop mandatory audio when no encoder works', async () => {
    await expect(
      planOutput(movie, { ...probes, audioEncoder: async () => false }, 3),
    ).rejects.toThrow('encoder')
  })
  it('inspects actual Matroska video, two audio tracks and timed UTF8 text', async () => {
    const bytes = await readFile('../../e2e/fixtures/tracks.mkv')
    const file = new Blob([bytes])
    const original = Blob.prototype.slice
    const backing = new NodeBlob([bytes])
    vi.spyOn(file, 'slice').mockImplementation((a, b) => {
      const part = original.call(file, a, b)
      const region = backing.slice(a, b)
      return Object.assign(part, {
        arrayBuffer: () => region.arrayBuffer(),
        text: () => region.text(),
      })
    })
    const signal = new AbortController().signal
    const tracks = await inspectMatroska(file, signal)
    expect(tracks.map((t) => t.codec)).toEqual([
      'V_MPEG4/ISO/AVC',
      'A_AAC',
      'A_AC3',
      'S_TEXT/UTF8',
    ])
    expect(tracks[3]).toMatchObject({ id: 4, language: 'eng' })
    const cues = await extractText(file, 4, signal)
    expect(cues).toHaveLength(2)
    expect(cues[1].startSeconds).toBeCloseTo(14, 0)
    expect(cues[1].text).toContain('second cue')
    await expect(
      extractText(file, 4, AbortSignal.abort()),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })
})
describe('stream generations', () => {
  it('anchors the trimmed timeline to a preceding keyframe', () => {
    expect(startOffset(205.1, 202.012)).toBe(202.012)
    expect(startOffset(1, -0.04)).toBe(0)
    expect(startOffset(3, undefined)).toBe(0)
  })
  it('never treats a gap as playable', () => {
    const ranges = {
      length: 2,
      start: (i: number) => [0, 30][i],
      end: (i: number) => [10, 40][i],
    }
    expect(bufferedEnd(ranges, 15)).toBeUndefined()
    expect(bufferedEnd(ranges, 30)).toBe(40)
  })
  it('drains active operations and drops queued fragments after cancellation', async () => {
    const q = new BufferQueue()
    const events: string[] = []
    const error = vi.fn()
    let release = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    const old = q.invalidate()
    q.enqueue(
      old,
      async () => {
        events.push('old')
        await gate
        throw new Error('stale')
      },
      error,
    )
    q.enqueue(
      old,
      async () => {
        events.push('stale')
      },
      error,
    )
    await Promise.resolve()
    const current = q.invalidate()
    q.enqueue(
      current,
      async () => {
        events.push('current')
      },
      error,
    )
    expect(events).toEqual(['old'])
    release()
    await vi.waitFor(() => expect(events).toEqual(['old', 'current']))
    expect(error).not.toHaveBeenCalled()
  })
  it('releases update listeners after completion, rejection and synchronous quota errors', async () => {
    const buffer = new EventTarget()
    const remove = vi.spyOn(buffer, 'removeEventListener')
    await update(buffer, () => {
      buffer.dispatchEvent(new Event('updateend'))
    })
    await expect(
      update(buffer, () => {
        buffer.dispatchEvent(new Event('error'))
      }),
    ).rejects.toThrow('fragment')
    await expect(
      update(buffer, () => {
        throw new DOMException('quota', 'QuotaExceededError')
      }),
    ).rejects.toThrow('quota')
    expect(remove).toHaveBeenCalledTimes(9)
  })
})
