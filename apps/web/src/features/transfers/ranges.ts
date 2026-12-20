import { extent, type Geometry } from './protocol'

export type Span = { start: number; end: number }
type Demand = Span & {
  signal: AbortSignal
  check: () => void
  cancel: () => void
}
// All intervals are half open. The index records only flushed, verified blocks.
export class VerifiedRanges {
  private done = new Set<number>()
  private next = 0
  private waiting = new Set<Demand>()
  bytes = 0
  constructor(
    readonly file: Geometry,
    indices: number[] = [],
  ) {
    for (const i of indices) this.commit(i)
  }
  has(index: number) {
    return this.done.has(index)
  }
  get contiguous() {
    return Math.min(this.file.size, this.next * this.file.blockSize)
  }
  commit(index: number) {
    if (this.has(index)) return false
    this.bytes += extent(this.file, index).length
    this.done.add(index)
    while (this.has(this.next)) this.next++
    for (const d of this.waiting) d.check()
    return true
  }
  private validate({ start, end }: Span) {
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end > this.file.size ||
      end <= start
    )
      throw new Error('Invalid range')
  }
  private missing({ start, end }: Span, inFlight?: Set<number>) {
    const block = this.file.blockSize
    for (
      let i = Math.max(this.next, Math.floor(start / block));
      i * block < end;
      i++
    )
      if (!this.has(i) && !inFlight?.has(i)) return i
  }
  available(span: Span) {
    this.validate(span)
    return this.missing(span) === undefined
  }
  pick(inFlight: Set<number>) {
    for (const d of this.waiting) {
      const urgent = this.missing(d, inFlight)
      if (urgent !== undefined) return urgent
    }
    return this.missing({ start: 0, end: this.file.size }, inFlight)
  }
  wait(span: Span, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    if (this.available(span)) return Promise.resolve()
    if (this.waiting.size >= 32) throw new Error('Too many pending reads')
    return new Promise((resolve, reject) => {
      const clear = () => {
        signal.removeEventListener('abort', d.cancel)
        this.waiting.delete(d)
      }
      const d: Demand = {
        ...span,
        signal,
        check: () => {
          if (this.available(d)) {
            clear()
            resolve()
          }
        },
        cancel: () => {
          clear()
          reject(new DOMException('Read cancelled', 'AbortError'))
        },
      }
      this.waiting.add(d)
      signal.addEventListener('abort', d.cancel, { once: true })
    })
  }
  cancel() {
    for (const d of this.waiting) d.cancel()
  }
}
