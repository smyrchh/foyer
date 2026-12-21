import { CustomSource, Input, MP4 } from 'mediabunny'

export type RangeReader = {
  size: number
  read: (
    start: number,
    end: number,
    signal: AbortSignal,
  ) => Promise<ArrayBuffer>
}
export type Remote = { size: number; port: MessagePort }

// Each worker generation has its own port. Terminating a seek also releases
// the receiver's priority demands, without touching committed blocks.
export function serve(reader: RangeReader, signal: AbortSignal): Remote {
  const { port1, port2 } = new MessageChannel()
  signal.addEventListener('abort', () => port1.close(), { once: true })
  port1.onmessage = async ({ data: { start, end, id } }) => {
    try {
      const bytes = await reader.read(start, end, signal)
      if (!signal.aborted) port1.postMessage({ id, bytes }, [bytes])
    } catch {
      if (!signal.aborted) port1.postMessage({ id })
    }
  }
  return { size: reader.size, port: port2 }
}
export function remoteReader({ port, size }: Remote): RangeReader {
  let next = 0
  const pending = new Map<number, (data: ArrayBuffer) => void>()
  port.onmessage = ({ data: { id, bytes } }) => {
    pending.get(id)?.(bytes)
    pending.delete(id)
  }
  return {
    size,
    read(start, end) {
      if (pending.size >= 16) throw new Error('Too many concurrent reads')
      return new Promise((resolve, reject) => {
        const id = next++
        pending.set(id, (bytes) =>
          bytes
            ? resolve(bytes)
            : reject(new Error('Verified range unavailable')),
        )
        port.postMessage({ id, start, end })
      })
    },
  }
}

export function rangeInput(reader: RangeReader, signal: AbortSignal) {
  return new Input({
    formats: [MP4],
    source: new CustomSource({
      getSize: () => reader.size,
      maxCacheSize: 8 * 1024 * 1024,
      prefetchProfile: 'fileSystem',
      read(start, end) {
        let offset = start
        return new ReadableStream<Uint8Array>({
          async pull(controller) {
            const limit = Math.min(end, offset + 256 * 1024)
            const data = await reader.read(offset, limit, signal)
            if (data.byteLength !== limit - offset)
              throw new Error('Short verified read')
            controller.enqueue(new Uint8Array(data))
            offset = limit
            if (offset === end) controller.close()
          },
        })
      },
    }),
  })
}
