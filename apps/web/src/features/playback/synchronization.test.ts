import { describe, expect, it } from 'vitest'
import {
  seekPolicy,
  networkRoundTrip,
  snapshotDisposition,
  driftCorrection,
  decoderCorrection,
  estimateServerOffset,
  expectedPosition,
  isNewerRevision,
} from './synchronization'
import type { PlaybackState } from '@foyer/contracts'

const state: PlaybackState = {
  roomId: '6ba7b810-9dad-11d1-80b4-00c04fd430c8',
  mediaId: '6ba7b810-9dad-11d1-80b4-00c04fd430c8',
  positionSeconds: 20,
  isPlaying: true,
  revision: 7,
  updatedAt: 10_000,
}

describe('playback synchronization math', () => {
  it('estimates server clock offset from a round trip midpoint', () => {
    expect(estimateServerOffset(1000, 1600, 1200)).toBe(500)
  })

  it('projects playing state from its server timestamp but holds paused position', () => {
    expect(expectedPosition(state, 12_500)).toBe(22.5)
    expect(expectedPosition({ ...state, isPlaying: false }, 12_500)).toBe(20)
  })

  it('uses a rate adjustment for moderate drift and seeks for large drift', () => {
    expect(driftCorrection(20.1, 20.2)).toEqual({
      kind: 'none',
      playbackRate: 1,
    })
    expect(driftCorrection(20, 20.6)).toEqual({
      kind: 'rate',
      playbackRate: 1.1,
    })
    expect(driftCorrection(22, 20)).toEqual({ kind: 'seek', playbackRate: 1 })
  })

  it('accepts only strictly newer playback revisions', () => {
    expect(isNewerRevision(5, 6)).toBe(true)
    expect(isNewerRevision(5, 5)).toBe(false)
    expect(isNewerRevision(5, 4)).toBe(false)
  })
})

it('reconciles equal revisions, ignores stale replies and accepts a restarted authority at zero', () => {
  const current = { ...state, serverSessionId: 'first' }
  expect(snapshotDisposition(current, current)).toBe('reconcile')
  expect(snapshotDisposition(current, { ...current, revision: 6 })).toBe(
    'ignore',
  )
  expect(
    snapshotDisposition(current, {
      ...current,
      revision: 0,
      serverSessionId: 'second',
    }),
  ).toBe('restart')
})

it('catches up after a slow seek without seeking into the same decoder delay again', () => {
  expect(decoderCorrection(310, 315, 5)).toEqual({
    kind: 'rate',
    playbackRate: 1.1,
  })
  expect(decoderCorrection(310, 315, 0).kind).toBe('seek')
  expect(decoderCorrection(310, 12, 5).kind).toBe('seek')
  expect(decoderCorrection(12, 310, 5).kind).toBe('seek')
})

it.each(['seeking', 'waiting'] as const)(
  'only interrupts a %s decoder for a new target on the same source',
  (status) => {
    const previous = { source: 'local', state }
    const checkpoint = {
      ...state,
      revision: 8,
      updatedAt: 12000,
      positionSeconds: 22,
    }
    const seek = { ...checkpoint, positionSeconds: 90 }
    expect(seekPolicy(previous, seek, 'local', status, 1).defer).toBe(
      status === 'waiting',
    )
    expect(
      seekPolicy(previous, checkpoint, 'local', status, 2, true).defer,
    ).toBe(true)
    expect(seekPolicy(previous, seek, 'local', status, 0, true).defer).toBe(
      true,
    )
    expect(
      seekPolicy(previous, seek, 'replacement', status, 2, true).defer,
    ).toBe(true)
    expect(
      seekPolicy(previous, seek, 'local', status, 1, true).supersedesSeek,
    ).toBe(true)
    expect(seekPolicy(previous, state, 'local', status, 2, true).defer).toBe(
      true,
    )
    expect(
      seekPolicy(
        { source: 'local', state: seek },
        seek,
        'local',
        status,
        1,
        true,
      ).defer,
    ).toBe(true)
  },
)
it('subtracts queue time from a round trip and drops samples after clock jumps', () => {
  const sample = { clientSentAt: 100, serverReceivedAt: 5100, serverTime: 5200 }
  expect(networkRoundTrip(sample, 250)).toBe(50)
  expect(networkRoundTrip(sample, 170)).toBeNull()
  expect(
    networkRoundTrip({ ...sample, serverReceivedAt: undefined }, 250),
  ).toBeNull()
})
