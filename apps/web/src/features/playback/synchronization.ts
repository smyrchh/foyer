import type { PlaybackState } from '@afterhours/contracts'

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
) {
  return serverTime - (clientSentAt + clientReceivedAt) / 2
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

// Repeated snapshots can correct a decoder clock without changing canonical state.
export function snapshotDisposition(
  current: PlaybackState | null,
  incoming: PlaybackState,
) {
  if (!current) return 'accept'
  if (incoming.serverSessionId !== current.serverSessionId) return 'restart'
  if (incoming.revision < current.revision) return 'ignore'
  return incoming.revision === current.revision ? 'reconcile' : 'accept'
}
