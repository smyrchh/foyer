import { transferVersion, maxFileBytes } from '@afterhours/contracts'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils'

const kinds = [
  'ready',
  'want',
  'block',
  'data',
  'ack',
  'retry',
  'complete',
  'pause',
  'cancel',
] as const
export type Kind = (typeof kinds)[number]
export type Packet = {
  kind: Kind
  id: string
  token: string
  offset: number
  length: number
  payload: Uint8Array
}
export const headerSize = 48
const magic = 0x4148
const maxPayload = 32768
export function payloadLimit(sctp: number, frame = 32768) {
  const n = Math.min(maxPayload, frame, sctp - headerSize)
  if (!Number.isInteger(n) || n < 1024)
    throw new Error('Peer message size is too small.')
  return n
}

function uuid(data: Uint8Array) {
  const h = bytesToHex(data)
  return [
    h.slice(0, 8),
    h.slice(8, 12),
    h.slice(12, 16),
    h.slice(16, 20),
    h.slice(20),
  ].join('-')
}
function validate(p: Packet) {
  if (!kinds.includes(p.kind)) throw new Error('Invalid frame type')
  if (
    !Number.isSafeInteger(p.offset) ||
    p.offset < 0 ||
    p.offset > maxFileBytes ||
    !Number.isInteger(p.length) ||
    p.length < 0 ||
    p.length > 2097152
  )
    throw new Error('Invalid range')
  const size = p.payload.byteLength
  switch (p.kind) {
    case 'block':
    case 'ready':
      if (size !== 32) throw new Error('Invalid hash')
      break
    case 'data':
      if (!size || size !== p.length || size > maxPayload)
        throw new Error('Invalid data length')
      break
    default:
      if (size) throw new Error('Unexpected payload')
  }
  if (
    ['want', 'block', 'data', 'retry'].includes(p.kind) &&
    (!p.length || p.offset + p.length > maxFileBytes)
  )
    throw new Error('Invalid extent')
  if (['complete', 'cancel', 'pause'].includes(p.kind) && p.length !== 0)
    throw new Error('Invalid control')
  if ((p.kind === 'cancel' || p.kind === 'pause') && p.offset !== 0)
    throw new Error('Invalid control offset')
  if ((p.kind === 'complete' || p.kind === 'ready') && !p.offset)
    throw new Error('Missing file length')
}
export function encode(p: Packet) {
  validate(p)
  const bytes = new Uint8Array(headerSize + p.payload.byteLength)
  const view = new DataView(bytes.buffer)
  view.setUint16(0, magic)
  view.setUint8(2, transferVersion)
  view.setUint8(3, kinds.indexOf(p.kind))
  bytes.set(hexToBytes(p.id.replaceAll('-', '')), 4)
  bytes.set(hexToBytes(p.token.replaceAll('-', '')), 20)
  view.setBigUint64(36, BigInt(p.offset))
  view.setUint32(44, p.length)
  bytes.set(p.payload, headerSize)
  return bytes.buffer
}
export function decode(buffer: unknown): Packet {
  if (
    !(buffer instanceof ArrayBuffer) ||
    buffer.byteLength < headerSize ||
    buffer.byteLength > headerSize + maxPayload
  )
    throw new Error('Invalid frame size')
  const view = new DataView(buffer)
  const kind = kinds[view.getUint8(3)]
  if (
    view.getUint16(0) !== magic ||
    view.getUint8(2) !== transferVersion ||
    !kind
  )
    throw new Error('Unsupported transfer protocol')
  const p = {
    kind,
    id: uuid(new Uint8Array(buffer, 4, 16)),
    token: uuid(new Uint8Array(buffer, 20, 16)),
    offset: Number(view.getBigUint64(36)),
    length: view.getUint32(44),
    payload: new Uint8Array(buffer, headerSize),
  }
  validate(p)
  return p
}

export type Geometry = { size: number; blockSize: number }
export function validCommittedTotal(file: Geometry, total: number) {
  // The short final block may have been requested out of order.
  return (
    Number.isSafeInteger(total) &&
    total >= 0 &&
    total <= file.size &&
    (total % file.blockSize === 0 ||
      total % file.blockSize === file.size % file.blockSize)
  )
}
export function extent(file: Geometry, index: number) {
  const offset = index * file.blockSize
  if (!Number.isSafeInteger(index) || index < 0 || offset >= file.size)
    throw new Error('Block outside file')
  return { offset, length: Math.min(file.blockSize, file.size - offset) }
}
export function blockIndex(
  file: Geometry,
  p: Pick<Packet, 'offset' | 'length'>,
) {
  const index = p.offset / file.blockSize
  if (extent(file, index).length !== p.length)
    throw new Error('Invalid block length')
  return index
}
export class Assembly {
  private cursor = 0
  private data: Uint8Array
  constructor(
    readonly index: number,
    private start: number,
    length: number,
    readonly hash: string,
  ) {
    this.data = new Uint8Array(length)
  }
  append(p: Packet) {
    if (
      p.offset !== this.start + this.cursor ||
      p.length !== p.payload.length ||
      this.cursor + p.length > this.data.length
    )
      throw new Error('Overlapping or missing frame')
    this.data.set(p.payload, this.cursor)
    this.cursor += p.length
    if (this.cursor === this.data.length) return this.data.buffer
  }
}
