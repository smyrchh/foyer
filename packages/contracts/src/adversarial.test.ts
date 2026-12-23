import { describe, expect, it } from 'vitest'
import {
  musicCommandSchema,
  playbackCommandSchema,
  roomCreateSchema,
  roomSnapshotSchema,
  settingsSchema,
  subtitleSelectSchema,
  transferSignalSchema,
} from './index.js'

const ROOM_ID = '6ba7b810-9dad-11d1-80b4-00c04fd430c8'
const MEDIA_ID = '6ba7b811-9dad-11d1-80b4-00c04fd430c8'
const USER_ID = '6ba7b812-9dad-11d1-80b4-00c04fd430c8'

function deepNest(depth: number): Record<string, unknown> {
  let current: Record<string, unknown> = { leaf: 'x' }
  for (let i = 0; i < depth; i++) {
    current = { nested: current }
  }
  return current
}

describe('adversarial Zod validation', () => {
  it('rejects oversized constrained collections quickly without memory exhaustion', () => {
    const oversizedItems = Array.from({ length: 50_000 }, () => ({
      kind: 'video',
      key: MEDIA_ID,
    }))
    const oversizedTracks = Array.from({ length: 20_000 }, () => ({
      title: 'Track',
      artist: 'Artist',
      album: 'Album',
      duration: 120,
      fingerprint: 'a'.repeat(64),
    }))
    const oversizedGrants = Array.from({ length: 50_000 }, () => 'play')

    const start = performance.now()
    expect(
      transferSignalSchema.safeParse({
        version: 1,
        roomId: ROOM_ID,
        session: USER_ID,
        to: USER_ID,
        target: USER_ID,
        sequence: 1,
        body: { type: 'available', items: oversizedItems },
      }).success,
    ).toBe(false)

    expect(
      musicCommandSchema.safeParse({
        roomId: ROOM_ID,
        serverSessionId: USER_ID,
        revision: 0,
        action: { type: 'add', tracks: oversizedTracks },
      }).success,
    ).toBe(false)

    expect(
      roomCreateSchema.safeParse({
        username: 'Host',
        grants: oversizedGrants,
      }).success,
    ).toBe(false)

    const elapsedMs = performance.now() - start
    expect(elapsedMs).toBeLessThan(1000)
  })

  it('rejects oversized strings and SDP payloads', () => {
    expect(
      roomCreateSchema.safeParse({
        username: 'a'.repeat(200_000),
      }).success,
    ).toBe(false)

    expect(
      transferSignalSchema.safeParse({
        version: 1,
        roomId: ROOM_ID,
        session: USER_ID,
        to: USER_ID,
        target: USER_ID,
        sequence: 1,
        body: {
          type: 'sdp-offer',
          attempt: USER_ID,
          restart: false,
          sdp:
            'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n' +
            'a='.repeat(100_000),
        },
      }).success,
    ).toBe(false)
  })

  it('rejects deeply nested objects and prototype-polluting shapes', () => {
    const nested = deepNest(400)
    expect(roomCreateSchema.safeParse(nested).success).toBe(false)
    expect(
      playbackCommandSchema.safeParse({
        roomId: ROOM_ID,
        mediaId: MEDIA_ID,
        expectedRevision: 0,
        action: 'play',
        positionSeconds: nested,
      }).success,
    ).toBe(false)

    const polluted = JSON.parse(
      `{"roomId":"${ROOM_ID}","mediaId":"${MEDIA_ID}","subtitle":{"subtitleId":"${USER_ID}","filename":"a.srt","format":"srt","language":"en","sizeBytes":10,"fingerprint":"${'a'.repeat(64)}"},"__proto__":{"polluted":true}}`,
    )
    expect(subtitleSelectSchema.safeParse(polluted).success).toBe(false)
  })

  it('rejects malformed numbers, arrays, and invalid discriminated unions', () => {
    for (const badPosition of [NaN, Infinity, -Infinity, -0.01, '10', null]) {
      expect(
        playbackCommandSchema.safeParse({
          roomId: ROOM_ID,
          mediaId: MEDIA_ID,
          expectedRevision: 1,
          action: 'seek',
          positionSeconds: badPosition,
        }).success,
      ).toBe(false)
    }

    expect(
      roomSnapshotSchema.safeParse({
        roomId: ROOM_ID,
        hostUserId: USER_ID,
        maxParticipants: 3,
        status: 'open',
        participants: { 0: { userId: USER_ID }, length: 1 },
      }).success,
    ).toBe(false)

    expect(
      settingsSchema.safeParse({
        roomId: ROOM_ID,
        version: 0,
        action: 'unknownAction',
      }).success,
    ).toBe(false)
  })

  it('remains fast and bounded across repeated invalid requests', () => {
    const malformed = {
      roomId: ROOM_ID,
      serverSessionId: USER_ID,
      revision: -5,
      action: {
        type: 'add',
        tracks: Array.from({ length: 200 }, () => ({ invalid: true })),
      },
    }
    const start = performance.now()
    for (let i = 0; i < 1000; i++) {
      expect(musicCommandSchema.safeParse(malformed).success).toBe(false)
    }
    expect(performance.now() - start).toBeLessThan(1500)
  })
})
