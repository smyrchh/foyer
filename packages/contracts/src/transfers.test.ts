import { randomUUID } from 'node:crypto'
import { it, expect } from 'vitest'
import {
  transferSignalSchema,
  privateSignalSchema,
  maxFileBytes,
} from './transfers.js'
const id = randomUUID()
const message = {
  version: 1,
  session: id,
  roomId: id,
  to: randomUUID(),
  target: id,
  sequence: 1,
}
const file = {
  name: 'film.mp4',
  hash: '0'.repeat(64),
  blockSize: 1048576,
  size: maxFileBytes,
}
const offer = { type: 'offer', transferId: id, token: id, file }
it('limits descriptions to a single data transport', () => {
  const parse = (sdp: string) =>
    transferSignalSchema.safeParse({
      ...message,
      body: { type: 'sdp-offer', attempt: id, restart: false, sdp },
    }).success
  const data = 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
  expect(parse(data)).toBe(true)
  expect(parse(data + 'm=audio 9 RTP/AVP 0\r\n')).toBe(false)
  expect(parse(data + data)).toBe(false)
  expect(parse(data + 'a'.repeat(16384))).toBe(false)
})
it('accepts only scoped, versioned offers and server-stamped deliveries', () => {
  const value = { ...message, body: offer }
  expect(transferSignalSchema.parse(value)).toEqual(value)
  expect(transferSignalSchema.safeParse({ ...value, from: id }).success).toBe(
    false,
  )
  expect(privateSignalSchema.safeParse({ ...value, from: id }).success).toBe(
    true,
  )
  expect(privateSignalSchema.safeParse(value).success).toBe(false)
  for (const patch of [
    { version: 2 },
    { sequence: -1 },
    { session: undefined },
    { target: '' },
  ]) {
    expect(transferSignalSchema.safeParse({ ...value, ...patch }).success).toBe(
      false,
    )
  }
})
it('rejects path components, unbounded sizes and extra metadata', () => {
  for (const patch of [
    { name: '../item' },
    { name: 'a\\b' },
    { name: 'a\u202Egpj.exe' },
    { name: 'a'.repeat(201) },
    { size: 0 },
    { size: maxFileBytes + 1 },
    { blockSize: 0 },
    { hash: 'hi' },
    { payload: 'anything' },
  ]) {
    expect(
      transferSignalSchema.safeParse({
        ...message,
        body: { ...offer, file: { ...file, ...patch } },
      }).success,
    ).toBe(false)
  }
})
