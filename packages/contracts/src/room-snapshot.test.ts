import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import {
  can,
  collaborative,
  everyone,
  legacy,
  roomSnapshotSchema,
} from './index.js'

it('validates membership before broadcasting database responses', () => {
  const hostUserId = randomUUID()
  const host = {
    userId: hostUserId,
    username: 'Rin',
    online: true,
    isHost: true,
  }
  const room = {
    roomId: randomUUID(),
    status: 'open',
    hostUserId,
    maxParticipants: 3,
    participants: [host],
  }
  expect(roomSnapshotSchema.parse({ ...room, extra: 'private' })).toEqual(room)
  for (const participants of [
    [host, host],
    [{ ...host, online: 'yes' }],
    Array.from({ length: 4 }, () => ({ ...host, userId: randomUUID() })),
  ]) {
    expect(
      roomSnapshotSchema.safeParse({ ...room, participants }).success,
    ).toBe(false)
  }
  // A snapshot can temporarily have no unexpired participants.
  expect(
    roomSnapshotSchema.safeParse({ ...room, participants: [] }).success,
  ).toBe(true)
})

it('keeps shared listening independent of video authority and room management', () => {
  const room = roomSnapshotSchema.parse({
    roomId: randomUUID(),
    status: 'open',
    hostUserId: randomUUID(),
    ownerId: randomUUID(),
    persistent: true,
    maxParticipants: 3,
    participants: [],
    grants: legacy,
  })
  const viewer = randomUUID()
  expect(can(room, viewer, 'play')).toBe(false)
  expect(can(room, viewer, 'musicPlay')).toBe(true)
  expect(can(room, viewer, 'musicSeek')).toBe(true)
  expect(can({ ...room, grants: collaborative }, viewer, 'musicPlay')).toBe(
    false,
  )
  expect(can({ ...room, grants: everyone }, viewer, 'play')).toBe(true)
  expect(can({ ...room, grants: everyone }, viewer, 'manage')).toBe(false)
  expect(can(room, room.hostUserId, 'settings')).toBe(false)
  expect(can(room, room.ownerId!, 'settings')).toBe(true)
})
