import { File as NodeFile } from 'node:buffer'
import { it, expect, vi } from 'vitest'
import { inspectAudio, matchesAudio } from './audio'

// A small PCM WAVE with an actual RIFF INFO title. Only the browser decoder is simulated.
it('reads embedded tags, falls back to the filename and matches renamed copies', async () => {
  function chunk(name: string, data: Buffer) {
    const header = Buffer.alloc(8)
    header.write(name)
    header.writeUInt32LE(data.length, 4)
    return Buffer.concat([header, data, Buffer.alloc(data.length % 2)])
  }
  function wav(tagged: boolean) {
    const fmt = Buffer.alloc(16)
    fmt.writeUInt16LE(1)
    fmt.writeUInt16LE(1, 2)
    fmt.writeUInt32LE(8000, 4)
    fmt.writeUInt32LE(8000, 8)
    fmt.writeUInt16LE(1, 12)
    fmt.writeUInt16LE(8, 14)
    const info = Buffer.concat([
      Buffer.from('INFO'),
      chunk('INAM', Buffer.from('Night drive\0')),
      chunk('IART', Buffer.from('Guest\0')),
    ])
    return chunk(
      'RIFF',
      Buffer.concat([
        Buffer.from('WAVE'),
        chunk('fmt ', fmt),
        ...(tagged ? [chunk('LIST', info)] : []),
        chunk('data', Buffer.alloc(8000)),
      ]),
    )
  }
  vi.stubGlobal('File', NodeFile)
  vi.stubGlobal('URL', {
    createObjectURL: () => 'blob:test',
    revokeObjectURL: () => {},
  })
  vi.stubGlobal('document', {
    createElement: () => ({
      duration: 1,
      onloadedmetadata: () => {},
      set src(_url: string) {
        queueMicrotask(() => this.onloadedmetadata())
      },
      removeAttribute: () => {},
      load: () => {},
    }),
  })
  try {
    const tagged = await inspectAudio(
      new File([new Uint8Array(wav(true))], 'audio.wav', { type: 'audio/wav' }),
    )
    expect(tagged.metadata).toMatchObject({
      title: 'Night drive',
      artist: 'Guest',
      duration: 1,
    })
    const renamed = await inspectAudio(
      new File([new Uint8Array(wav(true))], 'copy.wav', { type: 'audio/wav' }),
    )
    expect(matchesAudio(renamed, tagged.metadata)).toBe(true)
    const other = await inspectAudio(
      new File([new Uint8Array(wav(false))], 'untitled.wav', {
        type: 'audio/wav',
      }),
    )
    expect(other.metadata.title).toBe('untitled.wav')
    expect(matchesAudio(other, tagged.metadata)).toBe(false)
    expect(matchesAudio(undefined, tagged.metadata)).toBe(false)
  } finally {
    vi.unstubAllGlobals()
  }
})
