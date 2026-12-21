export const thresholds = {
  fraction: 0.05,
  cap: 128 * 1024 ** 2,
  normal: 30,
  marginal: 45,
  slow: 60,
  warning: 10,
  stop: 4,
  recover: 24,
}
export function admission({
  size,
  bytes,
  duration,
  remaining,
  ahead,
  decode,
  speed,
  settled,
  completed,
}: {
  size: number
  bytes: number
  duration: number
  remaining: number
  ahead: number
  decode: boolean
  speed: number
  settled: boolean
  completed: boolean
}) {
  const ratio = (speed * duration) / size
  const slow = settled && ratio < 1
  const goal = completed
    ? 1
    : slow
      ? thresholds.slow
      : !settled || ratio < 1.35
        ? thresholds.marginal
        : thresholds.normal
  const target = Math.min(goal, Math.max(0, remaining - 0.25))
  const minimum = Math.min(
    thresholds.cap,
    Math.ceil(size * thresholds.fraction),
  )
  const reason =
    bytes < minimum
      ? 'Checking the first blocks'
      : !decode
        ? 'Waiting for the decoder'
        : ahead < target
          ? slow
            ? 'Download slower than playback. Buffering extra video. You can wait for the full file.'
            : 'Building a playable buffer'
          : ''
  return {
    reason,
    target,
    slow,
    ready: !reason,
    eta:
      settled && speed > 0 && reason && decode && ratio > 1
        ? Math.ceil(
            Math.max((minimum - bytes) / speed, (target - ahead) / ratio),
          )
        : undefined,
  }
}
