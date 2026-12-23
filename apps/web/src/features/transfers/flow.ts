import { bytesToHex, hexToBytes } from '@noble/hashes/utils'
import { Disk } from './disk'
import { digest } from './integrity'
import { limits, maxCredits } from './limits'
import { checkpoint, committed, invalidate, type Manifest } from './manifest'
import {
  Assembly,
  blockIndex,
  encode,
  extent,
  payloadLimit,
  validCommittedTotal,
  type Packet,
  type Kind,
} from './protocol'
import { VerifiedRanges, type Span } from './ranges'
import type { Peer } from './peer'
import type { Scheduler, Pump } from './scheduler'

type Hooks = {
  progress: (bytes: number) => void
  checking: (bytes: number) => void
  verify: () => void
  complete: () => void
  fail: (message: string, terminal?: boolean) => void
  lost: () => void
}

class ChannelUnavailable extends Error {}

abstract class Flow {
  protected stopped = false
  protected token: string
  constructor(
    protected m: Manifest,
    protected peer: Peer,
    protected hooks: Hooks,
  ) {
    this.token = m.token
  }
  protected send(
    kind: Kind,
    offset = 0,
    length = 0,
    payload = new Uint8Array(),
  ) {
    const dc = this.peer.channel
    if (this.stopped) return
    if (
      !this.peer.authorized ||
      !dc ||
      dc.readyState !== 'open' ||
      dc.bufferedAmount > limits.high + 256 * 1024
    )
      throw new ChannelUnavailable()
    const data = encode({
      id: this.m.id,
      token: this.token,
      kind,
      offset,
      length,
      payload,
    })
    if (data.byteLength > this.peer.maxSize)
      throw new Error('Message too large')
    try {
      dc.send(data)
    } catch {
      throw new ChannelUnavailable()
    }
  }
  protected range(kind: Kind, index: number, payload?: Uint8Array) {
    const { offset, length } = extent(this.m.file, index)
    this.send(kind, offset, length, payload)
  }
  control(kind: 'pause' | 'cancel') {
    try {
      this.send(kind)
    } catch {
      /* Socket coordination remains available. */
    }
  }
  abstract packet(p: Packet): void
  abstract stop(): void
}

export class Upload extends Flow {
  private outstanding = new Set<number>()
  private sent = new Set<number>()
  private attempts = new Map<number, number>()
  private initial?: number
  private queue: number[] = []
  private reading = false
  private block?: {
    index: number
    data: Uint8Array
    cursor: number
    hash: Uint8Array
  }
  private frame: number
  private pump: Pump = {
    buffered: () => this.peer.channel?.bufferedAmount ?? Infinity,
    step: () => this.step(),
    failed: () => this.hooks.lost(),
  }
  constructor(
    m: Manifest,
    peer: Peer,
    hooks: Hooks,
    private scheduler: Scheduler,
    private source: File,
  ) {
    super(m, peer, hooks)
    this.frame = payloadLimit(peer.maxSize, limits.frame)
    this.send('ready', m.file.size, m.file.blockSize, hexToBytes(m.file.hash))
    scheduler.add(this.pump)
  }
  packet(p: Packet) {
    const { file } = this.m
    if (p.kind === 'ack') {
      if (!validCommittedTotal(file, p.offset))
        throw new Error('Invalid acknowledgement')
      if (!p.length) {
        if (this.initial !== undefined)
          throw new Error('Repeated initial checkpoint')
      } else {
        const index = p.length - 1
        if (
          !this.sent.has(index) ||
          !this.outstanding.delete(index) ||
          this.initial === undefined ||
          p.offset !== this.initial + extent(file, index).length
        )
          throw new Error('Unexpected acknowledgement')
      }
      this.initial = p.offset
      this.hooks.progress(p.offset)
      if (p.offset === file.size) this.hooks.verify()
      return
    }
    if (
      p.kind === 'complete' &&
      p.offset === file.size &&
      this.initial === file.size
    ) {
      this.hooks.complete()
      return
    }
    if (
      this.initial === undefined ||
      this.initial === file.size ||
      !['want', 'retry'].includes(p.kind)
    )
      throw new Error('Unexpected control')
    const index = blockIndex(file, p)
    if (p.kind === 'retry') {
      const attempts = (this.attempts.get(index) ?? 0) + 1
      if (
        !this.outstanding.has(index) ||
        !this.sent.delete(index) ||
        attempts > 2
      )
        throw new Error('Invalid retry')
      this.attempts.set(index, attempts)
    } else {
      if (
        this.outstanding.size >= maxCredits ||
        this.sent.has(index) ||
        this.outstanding.has(index)
      )
        throw new Error('Duplicate or excess request')
      this.outstanding.add(index)
    }
    this.queue.push(index)
    this.scheduler.wake()
  }
  get diskBusy() {
    return this.reading
  }
  private async read(index: number) {
    this.reading = true
    try {
      const { offset, length } = extent(this.m.file, index)
      const data = new Uint8Array(
        await this.source.slice(offset, offset + length).arrayBuffer(),
      )
      if (data.length !== length) throw new Error('Short read')
      const hash = hexToBytes(await digest(data))
      if (this.stopped) return
      this.block = { index, data, cursor: 0, hash }
      this.reading = false
      this.scheduler.wake()
    } catch {
      if (!this.stopped)
        this.hooks.fail('Cannot read the original. Select it again.')
    }
  }
  private step() {
    if (this.stopped || this.reading) return false
    const block = this.block
    if (!block) {
      const index = this.queue.shift()
      if (index !== undefined) void this.read(index)
      return false
    }
    if (!block.cursor) this.range('block', block.index, block.hash)
    const data = block.data.subarray(block.cursor, block.cursor + this.frame)
    this.send(
      'data',
      block.index * this.m.file.blockSize + block.cursor,
      data.length,
      data,
    )
    block.cursor += data.length
    if (block.cursor === block.data.length) {
      this.sent.add(block.index)
      this.block = undefined
    }
    return true
  }
  stop() {
    this.stopped = true
    this.scheduler.remove(this.pump)
    this.block = undefined
  }
}

type Inspection = { invalid: number[]; hash: string }
export class Download extends Flow {
  private disk: Disk
  private ranges: VerifiedRanges
  private inFlight = new Set<number>()
  private writing = new Set<number>()
  private errors = 0
  private ready = false
  private partial?: Assembly
  private queue = Promise.resolve()
  private checking = false
  constructor(m: Manifest, peer: Peer, hooks: Hooks) {
    super(m, peer, hooks)
    this.disk = new Disk(hooks.checking)
    this.ranges = new VerifiedRanges(m.file)
  }
  get diskBusy() {
    return this.checking || this.writing.size > 0
  }
  get readable() {
    return this.ready && !this.stopped
  }
  get awaitingIdentity() {
    return !this.ready && !this.checking && !this.stopped
  }
  get awaitingFirstBlock() {
    return (
      this.readable &&
      !this.checking &&
      !this.ranges.bytes &&
      !this.partial &&
      !this.writing.size
    )
  }
  get contiguous() {
    return this.ranges.contiguous
  }
  // A range consumer can raise priority, and abort obsolete demand on seek.
  async readVerified(span: Span, signal: AbortSignal) {
    if (!this.ready || span.end - span.start > this.m.file.blockSize)
      throw new Error('Read one bounded span at a time')
    await this.ranges.wait(span, signal)
    signal.throwIfAborted()
    const data = await this.disk.run<ArrayBuffer>({ op: 'read', ...span })
    signal.throwIfAborted()
    return data
  }
  private enqueue(job: () => Promise<void>) {
    this.queue = this.queue
      .then(() => {
        if (!this.stopped) return job()
      })
      .catch((error) => {
        if (this.stopped) return
        if (error instanceof ChannelUnavailable) return this.hooks.lost()
        this.hooks.fail(
          error?.name === 'QuotaExceededError' ||
            error?.message?.startsWith('Storage full.')
            ? 'Storage full. Free space and retry.'
            : 'Cannot write or verify local storage. Check disk space and retry.',
        )
      })
  }
  packet(p: Packet) {
    if (p.kind === 'ready') {
      const { file } = this.m
      if (
        this.checking ||
        this.ready ||
        p.offset !== file.size ||
        p.length !== file.blockSize ||
        bytesToHex(p.payload) !== file.hash
      )
        throw new Error('Invalid source identity')
      this.checking = true
      this.enqueue(() => this.restore())
      return
    }
    if (!this.ready || this.checking) throw new Error('Unexpected data')
    if (p.kind === 'block') {
      const index = blockIndex(this.m.file, p)
      if (
        this.partial ||
        !this.inFlight.has(index) ||
        this.writing.has(index) ||
        this.ranges.has(index)
      )
        throw new Error('Unexpected block')
      this.partial = new Assembly(
        index,
        p.offset,
        p.length,
        bytesToHex(p.payload),
      )
      return
    }
    const block = this.partial
    if (p.kind !== 'data' || !block) throw new Error('Missing block')
    const data = block.append(p)
    if (!data) return
    this.partial = undefined
    this.writing.add(block.index)
    this.enqueue(() => this.commit(block.index, block.hash, data))
  }
  private async restore() {
    const m = this.m
    await this.disk.run({
      op: 'open',
      key: m.key,
      file: { size: m.file.size, blockSize: m.file.blockSize },
    })
    const entries = await committed(m)
    if (entries.length) {
      const { invalid } = await this.disk.run<Inspection>({
        op: 'inspect',
        entries,
        final: false,
      })
      if (this.stopped) return
      const bad = new Set(invalid)
      if (invalid.length) await invalidate(m.key, invalid)
      for (const e of entries)
        if (!bad.has(e.index)) this.ranges.commit(e.index)
    }
    if (this.stopped) return
    this.ready = true
    this.checking = false
    this.hooks.progress(this.ranges.bytes)
    this.send('ack', this.ranges.bytes)
    this.request()
  }
  private request() {
    if (this.ranges.bytes === this.m.file.size) {
      this.checking = true
      this.hooks.verify()
      this.enqueue(() => this.finish())
      return
    }
    while (this.inFlight.size < limits.credits) {
      const index = this.ranges.pick(this.inFlight)
      if (index === undefined) return
      this.inFlight.add(index)
      this.range('want', index)
    }
  }
  private async commit(index: number, hash: string, data: ArrayBuffer) {
    const valid = await this.disk.run<boolean>({ op: 'put', index, hash, data })
    if (this.stopped) return
    if (!valid) {
      this.writing.delete(index)
      if (++this.errors > 2)
        return this.hooks.fail(
          'Repeated corrupt blocks. Ask for a new copy.',
          true,
        )
      this.range('retry', index)
      return
    }
    // Never advance UI, window or ACK before BOTH durable operations.
    await checkpoint(this.m, { index, hash })
    if (this.stopped) return
    this.writing.delete(index)
    this.inFlight.delete(index)
    this.ranges.commit(index)
    this.hooks.progress(this.ranges.bytes)
    if (this.peer.open && this.peer.authorized)
      this.send('ack', this.ranges.bytes, index + 1)
    this.request()
  }
  private async finish() {
    const entries = await committed(this.m)
    const { hash, invalid } = await this.disk.run<Inspection>({
      op: 'inspect',
      entries,
      final: true,
    })
    if (this.stopped) return
    if (invalid.length) {
      this.ready = false
      await invalidate(this.m.key, invalid)
      if (!this.stopped)
        this.hooks.fail(
          'Stored blocks changed. Retry to fetch the damaged ranges.',
        )
      return
    }
    if (hash !== this.m.file.hash)
      return this.hooks.fail(
        'File identity mismatch. Discard this copy and ask for a new offer.',
        true,
      )
    this.ready = false
    await this.disk.run({ op: 'close' })
    if (this.stopped) return
    this.m.received = Date.now()
    await checkpoint({ ...this.m, phase: 'completed' })
    if (this.stopped) return
    try {
      this.send('complete', this.m.file.size)
    } catch {
      /* The sender can reconcile on rejoin. */
    }
    this.hooks.complete()
  }
  stop() {
    this.stopped = true
    this.partial = undefined
    this.ranges.cancel()
    this.disk.stop()
  }
}
