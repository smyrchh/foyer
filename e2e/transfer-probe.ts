import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, open, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { Page } from '@playwright/test'

export const MiB = 1024 ** 2
// Grow a deterministic, playable MP4 with a standards-defined free box.
// Use sparse files so the fixture generator never allocates the full payload.
export async function movie(
  path: string,
  mib: number,
  change = false,
  source = 'e2e/fixtures/seek-six-minutes.mp4',
) {
  if (!Number.isSafeInteger(mib) || mib < 1 || mib > 65536)
    throw new RangeError('Use an integer size from 1 to 65536 MiB.')
  await copyFile(resolve(source), path)
  const length = (await stat(path)).size
  const file = await open(path, 'r+')
  try {
    const boxSize = mib * MiB - length
    if (boxSize < 8)
      throw new Error('Fixture must be larger than the source clip.')
    const large = boxSize > 0xffffffff
    const header = Buffer.alloc(large ? 16 : 8)
    header.writeUInt32BE(large ? 1 : boxSize)
    header.write('free', 4)
    if (large) header.writeBigUInt64BE(BigInt(boxSize), 8)
    await file.write(header, 0, header.length, length)
    await file.truncate(mib * MiB)
    // Distinct markers make exchanges of otherwise empty blocks detectable.
    for (let i = Math.ceil((length + header.length) / MiB); i < mib; i++) {
      const marker = Buffer.from('Afterhours ' + i)
      await file.write(marker, 0, marker.length, i * MiB)
    }
    if (change) await file.write(Buffer.from('!'), 0, 1, (mib * MiB) / 2 + 100)
  } finally {
    await file.close()
  }
  return path
}
export async function digestFile(path: string) {
  const h = createHash('sha256')
  for await (const bytes of createReadStream(path)) h.update(bytes)
  return h.digest('hex')
}
declare global {
  interface Window {
    rtcTest: {
      peers: RTCPeerConnection[]
      channels: RTCDataChannel[]
      payload: number
      acks: number
      lowOffset: number
      repeated: number
      beforeDrop: number
      opens: number
      closed: number
      delay: number
      corrupt: boolean
      denyWrite: boolean
      high: number
      maxGap: number
      heap: number
      first: number
      last: number
      finish: number
      recover: number
      drop: number
    }
  }
}
// Installed by Playwright only. Counts protocol payload bytes without retaining
// them. A close event and a new open are required, even if the socket is online.
export function instrument() {
  const m: Window['rtcTest'] = (window.rtcTest = {
    peers: [],
    channels: [],
    payload: 0,
    acks: 0,
    lowOffset: 0,
    repeated: 0,
    beforeDrop: 0,
    opens: 0,
    closed: 0,
    delay: 0,
    corrupt: false,
    denyWrite: false,
    high: 0,
    maxGap: 0,
    heap: 0,
    first: 0,
    last: 0,
    finish: 0,
    recover: 0,
    drop: 0,
  })
  const create = RTCPeerConnection.prototype.createDataChannel
  RTCPeerConnection.prototype.createDataChannel = function (...args) {
    const dc = create.apply(this, args)
    m.peers.push(this)
    m.channels.push(dc)
    dc.addEventListener('open', () => m.opens++)
    dc.addEventListener('close', () => m.closed++)
    const send = dc.send.bind(dc)
    dc.send = (data: unknown) => {
      if (!(data instanceof ArrayBuffer))
        throw new Error('Expected binary data')
      const header = new DataView(data)
      const kind = header.getUint8(3)
      const offset = Number(header.getBigUint64(36))
      if (kind === 3) {
        if (m.corrupt) {
          m.corrupt = false
          new Uint8Array(data)[48] ^= 1
        }
        m.payload += data.byteLength - 48
        if (offset < m.lowOffset) m.repeated += data.byteLength - 48
      }
      if (kind === 4) {
        m.acks = offset
        if (offset > 0) {
          m.first ||= performance.now()
          m.last = performance.now()
          if (m.drop && offset > m.beforeDrop)
            m.recover ||= performance.now() - m.drop
        }
      }
      if (kind === 6) m.finish = performance.now()
      send(data)
      m.high = Math.max(m.high, dc.bufferedAmount)
    }
    return dc
  }
  const post = Worker.prototype.postMessage
  Worker.prototype.postMessage = function (data, options) {
    const next = () =>
      post.call(this, data, options as StructuredSerializeOptions)
    if (data?.job?.op === 'put') {
      if (m.denyWrite) {
        m.denyWrite = false
        queueMicrotask(() =>
          this.dispatchEvent(
            new MessageEvent('message', {
              data: { id: data.id, error: 'Storage full' },
            }),
          ),
        )
        return
      }
      if (m.delay) {
        setTimeout(next, m.delay)
        return
      }
    }
    next()
  }
  let prev = performance.now()
  setInterval(() => {
    const now = performance.now()
    m.maxGap = Math.max(m.maxGap, now - prev)
    prev = now
    m.heap = Math.max(
      m.heap,
      (performance as Performance & { memory?: { usedJSHeapSize: number } })
        .memory?.usedJSHeapSize ?? 0,
    )
  }, 50)
}
export function metrics(p: Page) {
  return p.evaluate(() => {
    const {
      payload,
      acks,
      high,
      heap,
      maxGap,
      opens,
      closed,
      repeated,
      first,
      last,
      finish,
      recover,
    } = window.rtcTest
    return {
      payload,
      acks,
      high,
      heap,
      maxGap,
      opens,
      closed,
      repeated,
      first,
      last,
      finish,
      recover,
    }
  })
}
