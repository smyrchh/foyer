export type MatroskaStream = {
  type: 'video' | 'audio' | 'subtitle' | 'other'
  codec: string
  id?: number
  name?: string
  language?: string
  encoded?: boolean
}

// Read EBML element headers and skip payloads by offset. Clusters are never buffered.
export async function inspectMatroska(
  file: Blob,
  signal: AbortSignal,
): Promise<MatroskaStream[]> {
  let inspected = 0
  const header = elementReader((a, b) => file.slice(a, b).arrayBuffer(), signal)
  const root = await header(0, file.size)
  if (root.id !== 0x1a45dfa3)
    throw new Error('This file is not a Matroska container.')
  const streams: MatroskaStream[] = []
  async function visit(
    start: number,
    end: number,
    depth: number,
    stream?: MatroskaStream,
  ) {
    if (depth > 4) throw new Error('Invalid MKV metadata nesting.')
    for (let offset = start; offset < end;) {
      if (++inspected > 10000)
        throw new Error('MKV metadata is too complex to inspect safely.')
      const element = await header(offset, end)
      if (element.id === 0x18538067 || element.id === 0x1654ae6b) {
        await visit(element.start, element.end, depth + 1)
        if (streams.length) return
      } else if (element.id === 0xae) {
        const next: MatroskaStream = { type: 'other', codec: 'unknown' }
        await visit(element.start, element.end, depth + 1, next)
        streams.push(next)
      } else if (stream && element.id === 0x83) {
        if (element.end - element.start > 8)
          throw new Error('Invalid MKV track type.')
        const data = new Uint8Array(
          await file.slice(element.start, element.end).arrayBuffer(),
        )
        if (data.length > 8) throw new Error('Invalid MKV track type.')
        const kind = data.reduce((n, b) => n * 256 + b, 0)
        stream.type =
          kind === 1
            ? 'video'
            : kind === 2
              ? 'audio'
              : kind === 17
                ? 'subtitle'
                : 'other'
      } else if (stream && element.id === 0xd7) {
        if (element.end - element.start > 7)
          throw new Error('Invalid MKV track number.')
        stream.id = uint(
          new Uint8Array(
            await file.slice(element.start, element.end).arrayBuffer(),
          ),
        )
      } else if (stream && element.id === 0x6d80) {
        stream.encoded = true
      } else if (stream && [0x536e, 0x22b59c, 0x22b59d].includes(element.id)) {
        const value = await file
          .slice(element.start, Math.min(element.start + 128, element.end))
          .text()
        if (element.id === 0x536e) stream.name = value
        else stream.language = value
      } else if (stream && element.id === 0x86) {
        if (element.end - element.start > 256)
          throw new Error('Invalid MKV codec identifier.')
        stream.codec = await file.slice(element.start, element.end).text()
      }
      if (streams.length && element.id === 0x1654ae6b) return
      offset = element.end
    }
  }
  await visit(root.end, file.size, 0)
  return streams
}

const uint = (bytes: Uint8Array) => bytes.reduce((n, b) => n * 256 + b, 0)

function elementReader(
  read: (a: number, b: number) => Promise<ArrayBuffer>,
  signal: AbortSignal,
) {
  async function header(offset: number, end: number) {
    signal.throwIfAborted()

    const bytes = new Uint8Array(await read(offset, Math.min(offset + 16, end)))
    function vint(at: number, id: boolean) {
      const first = bytes[at]
      if (!first) throw new Error('Invalid MKV element header.')
      let length = 1,
        mask = 128
      while (!(first & mask)) {
        length++
        mask >>= 1
      }
      if (length > (id ? 4 : 8) || at + length > bytes.length)
        throw new Error('Truncated MKV header.')
      let value = BigInt(id ? first : first & (mask - 1))
      for (let i = 1; i < length; i++)
        value = value * 256n + BigInt(bytes[at + i])
      const unknown = !id && value === (1n << BigInt(7 * length)) - 1n
      if (!unknown && value > BigInt(Number.MAX_SAFE_INTEGER))
        throw new Error('MKV element exceeds safe offset limits.')
      return { length, value: Number(value), unknown }
    }
    const id = vint(0, true),
      size = vint(id.length, false)
    const start = offset + id.length + size.length
    const stop = size.unknown ? end : start + size.value
    if (stop > end || stop <= offset)
      throw new Error('MKV element extends outside the file.')
    return { id: id.value, start, end: stop, unknown: size.unknown }
  }

  return header
}

// Only invoked on explicit selection. Cache one window for dense block
// headers, skip packet bodies by offset and cap text before serialization.
export async function extractText(
  file: Blob,
  trackId: number,
  signal: AbortSignal,
) {
  let base = -1,
    cache = new ArrayBuffer(0)
  async function read(a: number, b: number) {
    signal.throwIfAborted()
    if (base < 0 || a < base || b > base + cache.byteLength) {
      base = a
      cache = await file.slice(a, Math.max(a + 65536, b)).arrayBuffer()
      signal.throwIfAborted()
    }
    return cache.slice(a - base, b - base)
  }
  const header = elementReader(read, signal)
  let tick = 0.001,
    bytes = 0,
    count = 0
  const cues: { startSeconds: number; endSeconds: number; text: string }[] = []
  const decoder = new TextDecoder('utf-8', { fatal: true })
  async function visit(start: number, end: number, cluster = 0, depth = 0) {
    if (depth > 4) throw new Error('Invalid subtitle metadata nesting.')
    let duration = 0,
      body: { startSeconds: number; text: string } | undefined
    for (let at = start; at < end;) {
      if (++count % 4096 === 0)
        await new Promise((resolve) => setTimeout(resolve, 0))
      const el = await header(at, end)
      const size = el.end - el.start
      if (el.unknown && el.id !== 0x18538067)
        throw new Error(
          'Unindexed streaming subtitles require an external SRT/VTT file.',
        )
      if ([0x18538067, 0x1549a966, 0x1f43b675, 0xa0].includes(el.id))
        await visit(el.start, el.end, cluster, depth + 1)
      else if ([0x2ad7b1, 0xe7, 0x9b].includes(el.id) && size <= 8) {
        const n = uint(new Uint8Array(await read(el.start, el.end)))
        if (el.id === 0x2ad7b1) tick = n / 1e9
        else if (el.id === 0xe7) cluster = n
        else duration = n
      } else if (el.id === 0xa1 || el.id === 0xa3) {
        const block = new Uint8Array(
          await read(el.start, Math.min(el.start + 11, el.end)),
        )
        const length = Math.clz32(block[0]) - 23
        if (length > 8 || size < length + 3)
          throw new Error('Invalid MKV block.')
        block[0] &= 255 >> length
        if (uint(block.subarray(0, length)) === trackId) {
          if (el.id === 0xa3 || block[length + 2] & 6)
            throw new Error(
              'This subtitle encoding needs an external SRT/VTT file.',
            )
          bytes += size
          if (bytes > 1048576 || cues.length >= 20000)
            throw new Error(
              'Embedded subtitles exceed the local caption limits.',
            )
          const time = cluster + new DataView(block.buffer).getInt16(length)
          const text = decoder
            .decode(await read(el.start + length + 3, el.end))
            .trim()
            .replace(/\r\n?/g, '\n')
            .replace(/\n+/g, '\n')
          if (text) body = { startSeconds: time * tick, text }
        }
      }
      at = el.end
    }
    if (body) {
      if (!duration)
        throw new Error(
          'Missing subtitle cue duration. Choose external subtitles.',
        )
      cues.push({ ...body, endSeconds: body.startSeconds + duration * tick })
    }
  }
  await visit(0, file.size)
  if (!cues.length)
    throw new Error('No readable text cues. Choose external subtitles.')
  return cues.sort((a, b) => a.startSeconds - b.startSeconds)
}
