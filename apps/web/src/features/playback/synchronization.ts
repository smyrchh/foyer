import type { PlayerStatus } from './decoder'
import type { PlaybackState, PlaybackSyncResponse } from '@foyer/contracts'

export type DriftCorrection =
  | { kind: 'none'; playbackRate: 1 }
  | { kind: 'rate'; playbackRate: 0.9 | 1.1 }
  | { kind: 'seek'; playbackRate: 1 }

export function isNewerRevision(
  currentRevision: number,
  incomingRevision: number,
) {
  return incomingRevision > currentRevision
}

export function estimateServerOffset(
  clientSentAt: number,
  serverTime: number,
  clientReceivedAt: number,
  serverReceivedAt = serverTime,
) {
  // Exclude queue and database time from network latency.
  return (serverReceivedAt - clientSentAt + (serverTime - clientReceivedAt)) / 2
}

export function expectedPosition(
  state: PlaybackState,
  estimatedServerNow: number,
) {
  const elapsed = state.isPlaying
    ? Math.max(0, estimatedServerNow - state.updatedAt) / 1000
    : 0
  return Math.max(0, state.positionSeconds + elapsed)
}

export function driftCorrection(
  localPosition: number,
  expected: number,
  smallDriftSeconds = 0.25,
  seekDriftSeconds = 1.25,
): DriftCorrection {
  const drift = expected - localPosition
  if (Math.abs(drift) <= smallDriftSeconds)
    return { kind: 'none', playbackRate: 1 }
  if (Math.abs(drift) >= seekDriftSeconds)
    return { kind: 'seek', playbackRate: 1 }
  return { kind: 'rate', playbackRate: drift > 0 ? 1.1 : 0.9 }
}

// After a slow decoder seek, the room clock has advanced by the time spent
// seeking. Seeking again to erase that delay can repeat the same stall.
export function decoderCorrection(
  local: number,
  expected: number,
  measuredSeekDelay: number,
): DriftCorrection {
  const correction = driftCorrection(local, expected)
  const behind = expected - local
  if (
    correction.kind === 'seek' &&
    measuredSeekDelay > 0 &&
    behind > 0 &&
    behind <= measuredSeekDelay + 1.25
  ) {
    return { kind: 'rate', playbackRate: 1.1 }
  }
  return correction
}

// Repeated snapshots can correct a decoder clock without changing canonical state.
export function snapshotDisposition(
  current: PlaybackState | null,
  incoming: PlaybackState,
) {
  if (!current) return 'accept'
  if (incoming.serverSessionId !== current.serverSessionId) return 'restart'
  if (
    incoming.revision < current.revision ||
    (incoming.revision === current.revision &&
      incoming.mediaId !== current.mediaId)
  )
    return 'ignore'
  return incoming.revision === current.revision ? 'reconcile' : 'accept'
}

// Reject backwards clock jumps instead of displaying an impossible negative latency.
export function networkRoundTrip(
  {
    clientSentAt,
    serverReceivedAt,
    serverTime,
  }: Pick<
    PlaybackSyncResponse,
    'clientSentAt' | 'serverReceivedAt' | 'serverTime'
  >,
  receivedAt: number,
) {
  if (serverReceivedAt === undefined || serverReceivedAt > serverTime)
    return null
  const elapsed = receivedAt - clientSentAt - (serverTime - serverReceivedAt)
  return elapsed >= 0 ? elapsed : null
}

// Waiting for frames at the old position can deadlock a range-driven source:
// only a seek will request the new range. Allow an acknowledged local seek
// through that wait. Other buffering viewers still recover at their own pace.
export function seekPolicy(
  previous: { source: string; state: PlaybackState } | null,
  next: PlaybackState,
  source: string,
  status: PlayerStatus,
  readyState: number,
  localSeek = false,
) {
  const sameMedia =
    previous?.source === source && previous.state.mediaId === next.mediaId
  const sameRevision =
    sameMedia &&
    previous.state.serverSessionId === next.serverSessionId &&
    previous.state.revision === next.revision
  const supersedesSeek =
    (status === 'seeking' || (localSeek && status === 'waiting')) &&
    readyState >= 1 &&
    sameMedia &&
    !sameRevision &&
    Math.abs(
      next.positionSeconds - expectedPosition(previous.state, next.updatedAt),
    ) > 0.25
  return {
    sameRevision,
    supersedesSeek,
    defer:
      !supersedesSeek &&
      (status === 'seeking' || status === 'waiting' || status === 'loading'),
  }
}
