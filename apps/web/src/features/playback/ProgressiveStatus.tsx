import type { PlaybackState } from '@afterhours/contracts'
import { expectedPosition } from './synchronization'
import { useEffect, useState, type RefObject } from 'react'
import type { Task } from '../transfers/task'
import { size } from '../transfers/TransferRow'
import { admission, thresholds } from './engine/admission'
import { bufferedEnd } from './engine/stream'
export function ProgressiveStatus({
  task,
  video,
  duration,
  joined,
  join,
  stop,
  state,
  offset,
}: {
  state: PlaybackState | null
  offset: number
  task: Task
  video: RefObject<HTMLVideoElement>
  duration: number
  joined: boolean
  join: () => void
  stop: () => void
}) {
  const [, tick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => tick((t) => t + 1), 400)
    return () => clearInterval(timer)
  }, [])
  const el = video.current
  const target = state
    ? Math.min(duration - 0.1, expectedPosition(state, Date.now() + offset))
    : 0
  const time = joined ? (el?.currentTime ?? 0) : Math.max(0, target)
  // Before admission the paused decoder can fall behind a running room.
  // Retarget only on meaningful movement, never on recurring time updates.
  useEffect(() => {
    if (
      joined ||
      !el ||
      el.seeking ||
      el.readyState < 1 ||
      Math.abs(el.currentTime - time) < (state?.isPlaying ? 8 : 0.5)
    )
      return
    el.currentTime = time
  }, [el, joined, time, state?.isPlaying])
  const ahead = el
    ? Math.max(0, (bufferedEnd(el.buffered, time) ?? time) - time)
    : 0
  const total = task.m.file.size
  const speed = task.rate.sustainable
  const done = task.status === 'completed'
  const gate = admission({
    size: total,
    bytes: task.bytes,
    duration,
    remaining: duration - time,
    ahead,
    decode: !!el && el.readyState >= 3 && !el.seeking,
    speed,
    settled: task.rate.measured,
    completed: done,
  })
  const low = ahead < thresholds.warning && duration - time > ahead + 0.35
  if (joined && done && !low) return null
  return (
    <div className="progressive-status" data-ready={gate.ready}>
      <strong>
        {joined && el?.seeking
          ? 'Seeking · waiting for verified data'
          : joined
            ? low
              ? 'Buffer running low'
              : 'Watching while downloading'
            : 'Preparing to watch'}
      </strong>
      <span>
        {Math.floor((task.bytes / total) * 100)}% · {size(task.bytes)} of{' '}
        {size(total)} · {size(speed)}/s · {Math.floor(ahead)} s playable ahead
      </span>
      <progress
        aria-label="Original downloaded"
        value={task.bytes}
        max={total}
      />
      <progress
        aria-label="Playable buffer"
        value={ahead}
        max={Math.max(gate.target, ahead, 1)}
      />
      {!joined && (
        <>
          <span role="status">
            {!el ? 'Checking MP4 metadata and file match' : gate.reason}
            {task.rate.settled && gate.eta && gate.eta > 0
              ? ' · about ' + gate.eta + ' s'
              : ''}
          </span>
          <button className="button" disabled={!gate.ready} onClick={join}>
            Join playback
          </button>
        </>
      )}
      {task.status !== 'transferring' && !done && (
        <span>Download {task.status}. Check File transfers.</span>
      )}
      <button className="text-button" onClick={stop}>
        Download only
      </button>
    </div>
  )
}
