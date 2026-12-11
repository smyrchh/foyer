export type MatroskaStream = {
  type: 'video' | 'audio' | 'subtitle' | 'other'
  codec: string
}

// Read EBML element headers and skip payloads by offset. Clusters are never buffered.
export async function inspectMatroska(
  file: Blob,
  signal: AbortSignal,
): Promise<MatroskaStream[]> {
  let inspected = 0
  async function header(offset: number, end: number) {
    signal.throwIfAborted()
    if (++inspected > 10000)
      throw new Error('MKV metadata is too complex to inspect safely.')
    const bytes = new Uint8Array(
      await file.slice(offset, Math.min(offset + 16, end)).arrayBuffer(),
    )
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
    return { id: id.value, start, end: stop }
  }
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
      const element = await header(offset, end)
      if (element.id === 0x18538067 || element.id === 0x1654ae6b)
        await visit(element.start, element.end, depth + 1)
      else if (element.id === 0xae) {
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
