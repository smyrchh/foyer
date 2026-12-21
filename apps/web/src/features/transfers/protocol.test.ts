// @vitest-environment node
import { expect, it, vi } from 'vitest'
import {
  Assembly,
  blockIndex,
  decode,
  encode,
  extent,
  headerSize,
  payloadLimit,
  validCommittedTotal,
  type Packet,
} from './protocol'
import { VerifiedRanges } from './ranges'
import {
  commitBlock,
  inspectBlocks,
  digest,
  hashFile,
  type DiskHandle,
} from './integrity'
import { canMove, terminal } from './state'
import { retryDelay } from './limits'
import { manifestSchema, expired } from './manifest'
import { safeName, Task } from './task'

const id = crypto.randomUUID(),
  token = crypto.randomUUID()
const packet: Packet = {
  id,
  token,
  kind: 'data',
  offset: 2 ** 33 + 13,
  length: 3,
  payload: Uint8Array.of(1, 2, 3),
}
const geometry = { size: 10, blockSize: 4 }
it('round trips offsets above 4 GiB and respects negotiated overhead', () => {
  expect(decode(encode(packet))).toEqual(packet)
  expect(payloadLimit(16384)).toBe(16384 - headerSize)
  expect(payloadLimit(Infinity)).toBe(32768)
  expect(() => payloadLimit(32)).toThrow()
})
it('rejects malformed lengths, versions, types, overflow and misalignment', () => {
  for (const index of [0, 2, 3, 36, 44]) {
    const buf = encode(packet)
    new Uint8Array(buf)[index] = 255
    expect(() => decode(buf)).toThrow()
  }
  for (const x of [
    'abc',
    new ArrayBuffer(3),
    new ArrayBuffer(99999),
    encode(packet).slice(0, -1),
  ])
    expect(() => decode(x)).toThrow()
  expect(() => encode({ ...packet, offset: -1 })).toThrow()
  expect(() => blockIndex(geometry, { offset: 3, length: 4 })).toThrow()
  expect(() => blockIndex(geometry, { offset: 8, length: 4 })).toThrow()
  expect(extent(geometry, 2)).toEqual({ offset: 8, length: 2 })
  expect(() => extent(geometry, 3)).toThrow()
})
it('rejects duplicate frames, overlaps and holes without a second allocation', () => {
  const a = new Assembly(0, 0, 6, '')
  expect(a.append({ ...packet, offset: 0 })).toBeUndefined()
  for (const offset of [0, 1, 4])
    expect(() => a.append({ ...packet, offset })).toThrow()
  expect(new Uint8Array(a.append({ ...packet, offset: 3 })!)).toEqual(
    Uint8Array.of(1, 2, 3, 1, 2, 3),
  )
})
it('rejects impossible checkpoint totals and non-zero cancellation offsets', () => {
  for (const n of [0, 2, 4, 6, 8, 10])
    expect(validCommittedTotal(geometry, n)).toBe(true)
  for (const n of [-1, 1, 7, 12, Infinity])
    expect(validCommittedTotal(geometry, n)).toBe(false)
  expect(() =>
    encode({ ...packet, kind: 'cancel', length: 0, payload: new Uint8Array() }),
  ).toThrow()
})
it('prioritizes demand, cancels stale seeks and counts each verified byte once', async () => {
  const v = new VerifiedRanges(geometry)
  const abort = new AbortController()
  const cancel = v.wait({ start: 9, end: 10 }, abort.signal)
  expect(v.pick(new Set())).toBe(2)
  abort.abort()
  await expect(cancel).rejects.toHaveProperty('name', 'AbortError')
  expect(v.pick(new Set())).toBe(0)
  const waiting = v.wait({ start: 3, end: 8 }, new AbortController().signal)
  v.commit(1)
  expect(v.commit(1)).toBe(false)
  expect(v.contiguous).toBe(0)
  expect(v.bytes).toBe(4)
  v.commit(0)
  await waiting
  expect(v.contiguous).toBe(8)
  expect(v.pick(new Set([2]))).toBeUndefined()
  expect(() => v.available({ start: 1, end: 11 })).toThrow()
  v.commit(2)
  expect(v.contiguous).toBe(10)
})
it('hashes a known answer with bounded reads and stops on abort', async () => {
  expect(await hashFile(new Blob(['abc']), () => {})).toBe(
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  )
  const file = new Blob([new Uint8Array(2 ** 21 + 1)])
  const slice = vi.spyOn(file, 'slice')
  const abort = new AbortController()
  await expect(
    hashFile(file, () => abort.abort(), abort.signal),
  ).rejects.toHaveProperty('name', 'AbortError')
  expect(slice).toHaveBeenCalledOnce()
  expect(slice).toHaveBeenCalledWith(0, 1048576)
})
it('rejects bad hashes before writes, flushes before success and finds corrupt or missing disk blocks', async () => {
  const data = new Uint8Array(10)
  const disk: DiskHandle = {
    read: (b, { at }) => {
      b.set(data.subarray(at, at + b.length))
      return b.length
    },
    write: vi.fn((b, { at }) => {
      data.set(b, at)
      return b.length
    }),
    flush: vi.fn(),
    getSize: () => data.length,
    truncate: vi.fn(),
    close: vi.fn(),
  }
  const bytes = Uint8Array.of(1, 2, 3, 4)
  const hash = await digest(bytes)
  expect(await commitBlock(disk, geometry, 0, bytes, 'wrong')).toBe(false)
  expect(disk.write).not.toHaveBeenCalled()
  await commitBlock(disk, geometry, 0, bytes, hash)
  expect(disk.flush).toHaveBeenCalledOnce()
  await expect(
    commitBlock({ ...disk, write: () => 2 }, geometry, 0, bytes, hash),
  ).rejects.toThrow('Short write')
  const entries = [
    { index: 0, hash },
    { index: 1, hash },
  ]
  expect(
    (await inspectBlocks(disk, geometry, entries, false, () => {})).invalid,
  ).toEqual([1])
  data[2] = 7
  expect(
    (
      await inspectBlocks(
        { ...disk, getSize: () => 5 },
        geometry,
        entries,
        false,
        () => {},
      )
    ).invalid,
  ).toEqual([0, 1])
  await expect(
    inspectBlocks(disk, geometry, entries, true, () => {}),
  ).rejects.toThrow('Incomplete')
})
it('validates persistent identities, expiry and safe names', () => {
  const m = {
    version: 1,
    key: id,
    id,
    token,
    self: id,
    room: id,
    peer: id,
    direction: 'send',
    phase: 'accepted',
    created: 1,
    touched: 10,
    file: {
      name: 'a.mov',
      size: 100,
      blockSize: 1048576,
      hash: 'c'.repeat(64),
    },
  }
  const manifest = manifestSchema.parse(m)
  expect(
    expired({ ...manifest, pinned: true, phase: 'completed' }, 90 * 86400000),
  ).toBe(false)
  for (const retainDays of [2, 7, 30] as const) {
    const file = { ...manifest, phase: 'completed' as const, retainDays }
    expect(expired(file, file.touched + retainDays * 86400000)).toBe(false)
    expect(expired(file, file.touched + retainDays * 86400000 + 1)).toBe(true)
  }
  expect(expired(manifest, 86400000)).toBe(false)
  expect(expired(manifest, 3 * 86400000)).toBe(true)
  expect(expired({ ...manifest, phase: 'completed' }, 3 * 86400000)).toBe(false)
  for (const patch of [
    { key: '../bad' },
    { version: 2 },
    { file: { ...m.file, hash: 'bad' } },
    { file: { ...m.file, name: '../x' } },
  ])
    expect(manifestSchema.safeParse({ ...m, ...patch }).success).toBe(false)
  expect(safeName('../a\u202eb\\c')).not.toMatch(/[/\\\u202e]/)
  expect(safeName('CON.srt')).toBe('_CON.srt')
  const t = new Task(manifest, 'hashing')
  expect(t.move('connecting')).toBe(true)
  expect(t.move('paused')).toBe(true)
  expect(t.move('waiting for sender')).toBe(true)
  expect(t.move('cancelled')).toBe(true)
  expect(t.move('transferring')).toBe(false)
})
it('enforces terminal boundaries and caps exponential retry delays', () => {
  expect(terminal('rejected')).toBe(true)
  expect(terminal('failed')).toBe(false)
  expect(canMove('offered', 'transferring')).toBe(false)
  expect(canMove('completed', 'reconnecting')).toBe(false)
  expect(retryDelay(1, () => 0.5)).toBe(1000)
  expect(retryDelay(20, () => 1)).toBeCloseTo(19200)
})
