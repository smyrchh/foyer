import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { roomSnapshotSchema } from './index.js'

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
