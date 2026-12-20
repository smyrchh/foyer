import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex } from '@noble/hashes/utils'
import { extent, type Geometry } from './protocol'

export async function digest(bytes: Uint8Array) {
  return bytesToHex(
    new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
  )
}
export async function hashFile(
  file: Blob,
  progress: (bytes: number) => void,
  signal?: AbortSignal,
) {
  const hash = sha256.create()
  const chunk = 1024 * 1024
  for (let offset = 0; offset < file.size; offset += chunk) {
    signal?.throwIfAborted()
    const data = new Uint8Array(
      await file.slice(offset, offset + chunk).arrayBuffer(),
    )
    if (data.length !== Math.min(chunk, file.size - offset))
      throw new Error('Short read')
    hash.update(data)
    progress(offset + data.length)
  }
  return bytesToHex(hash.digest())
}

export type DiskHandle = {
  read: (buffer: Uint8Array, options: { at: number }) => number
  write: (buffer: Uint8Array, options: { at: number }) => number
  flush: () => void
  close: () => void
  getSize: () => number
  truncate: (size: number) => void
}
export async function commitBlock(
  handle: DiskHandle,
  file: Geometry,
  index: number,
  data: Uint8Array,
  expected: string,
) {
  const { length, offset } = extent(file, index)
  if (data.length !== length) throw new Error('Invalid block')
  if ((await digest(data)) !== expected) return false
  if (handle.write(data, { at: offset }) !== length)
    throw new Error('Short write')
  handle.flush()
  return true
}
export type Checkpoint = { index: number; hash: string }
export async function inspectBlocks(
  handle: DiskHandle,
  file: Geometry,
  entries: Checkpoint[],
  final: boolean,
  progress: (bytes: number) => void,
) {
  const invalid: number[] = []
  const hash = sha256.create()
  const buffer = new Uint8Array(file.blockSize)
  const size = handle.getSize()
  let bytes = 0
  if (final && entries.length !== Math.ceil(file.size / file.blockSize))
    throw new Error('Incomplete')
  for (const { index, hash: expected } of entries) {
    const { offset, length } = extent(file, index)
    if (final && offset !== bytes) throw new Error('Unordered checkpoint')
    const data = buffer.subarray(0, length)
    if (
      offset + length > size ||
      handle.read(data, { at: offset }) !== length ||
      (await digest(data)) !== expected
    )
      invalid.push(index)
    else if (final) hash.update(data)
    bytes += length
    progress(bytes)
  }
  return {
    invalid,
    hash:
      final && size === file.size && !invalid.length
        ? bytesToHex(hash.digest())
        : '',
  }
}
