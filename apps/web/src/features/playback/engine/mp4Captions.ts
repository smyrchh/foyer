import type { Caption } from './plan'

// Mediabunny 1.x exposes only audio/video inputs. Read sample descriptions
// from moov, skipping mdat and all sample tables regardless of movie size.
export async function mp4Captions(file: Blob, signal: AbortSignal) {
  const tracks: Caption[] = []
  let budget = 8192
  async function boxes(
    start: number,
    end: number,
    track?: Caption,
  ): Promise<false | void> {
    for (let offset = start; offset + 8 <= end;) {
      signal.throwIfAborted()
      if (--budget < 0) throw new Error('MP4 has too many metadata boxes.')
      const data = new DataView(
        await file.slice(offset, Math.min(end, offset + 56)).arrayBuffer(),
      )
      const read = (at: number) =>
        String.fromCharCode(...new Uint8Array(data.buffer, at, 4))
      const size = data.getUint32(0)
      const header = size === 1 ? 16 : 8
      const length =
        size === 1 ? Number(data.getBigUint64(8)) : size || end - offset
      if (length < header || length > end - offset) break
      const name = read(4)
      if (name === 'moov' && !track) {
        await boxes(offset + header, offset + length, {
          id: 0,
          codec: '',
          language: 'und',
          supported: false,
        })
        return
      }
      if (track && name === 'trak' && track.id === 0) {
        const next = { ...track, id: -1 }
        await boxes(offset + header, offset + length, next)
        if (next.codec && next.id > 0) tracks.push(next)
      }
      if (track && track.id !== 0) {
        if (['mdia', 'minf', 'stbl'].includes(name)) {
          if ((await boxes(offset + header, offset + length, track)) === false)
            return false
        }
        const wide = length > header && data.getUint8(header) === 1
        if (name === 'tkhd')
          track.id = data.getUint32(header + (wide ? 20 : 12))
        if (name === 'mdhd') {
          const lang = data.getUint16(header + (wide ? 32 : 20))
          if (lang)
            track.language = [10, 5, 0]
              .map((n) => String.fromCharCode(96 + ((lang >> n) & 31)))
              .join('')
        }
        if (
          name === 'hdlr' &&
          !['text', 'sbtl', 'subt', 'clcp'].includes(read(header + 8))
        )
          return false
        if (name === 'stsd') {
          track.codec = read(header + 12)
          return false
        }
      }
      offset += length
    }
  }
  await boxes(0, file.size)
  return tracks
}
