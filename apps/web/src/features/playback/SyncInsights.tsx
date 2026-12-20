import { useEffect, useState, type RefObject } from 'react'
import type { PlaybackState } from '@afterhours/contracts'
import { Panel } from '../../components/ui/Commands'
import { timeLabel } from '../../components/media/Controls'
import { expectedPosition } from './synchronization'
import type { PlayerStatus } from './decoder'

type Props = {
  close: () => void
  video: RefObject<HTMLVideoElement>
  playback: PlaybackState | null
  offset: number
  lastSync: number | null
  roundTrip: number | null
  connected: boolean
  ready: boolean
  status: string
  decoder: PlayerStatus
  request: () => void
  feedback: string
  busy: boolean
}

export default function SyncInsights({
  close,
  video,
  playback,
  offset,
  lastSync,
  roundTrip,
  connected,
  ready,
  status,
  decoder,
  request,
  feedback,
  busy,
}: Props) {
  const [, refresh] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => refresh((n) => n + 1), 500)
    return () => window.clearInterval(timer)
  }, [])
  const local = ready ? video.current : null
  const room =
    connected && playback?.mediaId
      ? Math.min(
          local?.duration || Infinity,
          expectedPosition(playback, Date.now() + offset),
        )
      : null
  const drift = room !== null && local ? local.currentTime - room : null
  return (
    <Panel title="Sync insights" close={close}>
      <p>{status}</p>
      <dl>
        <div>
          <dt>Connection</dt>
          <dd>{connected ? 'Connected' : 'Reconnecting'}</dd>
        </div>
        <div>
          <dt>Network round trip</dt>
          <dd>{connected && roundTrip !== null ? roundTrip + ' ms' : '—'}</dd>
        </div>
        <div>
          <dt>Local video</dt>
          <dd>
            {ready
              ? decoder
              : playback?.mediaId
                ? 'File required'
                : 'No room video'}
          </dd>
        </div>
        <div>
          <dt>Local position</dt>
          <dd>{local ? timeLabel(local.currentTime) : '—'}</dd>
        </div>
        <div>
          <dt>Room position</dt>
          <dd>{room === null ? '—' : timeLabel(room)}</dd>
        </div>
        <div>
          <dt>Estimated drift</dt>
          <dd>
            {drift === null
              ? '—'
              : Math.abs(drift).toFixed(2) +
                ' s ' +
                (drift > 0 ? 'ahead' : drift < 0 ? 'behind' : '')}
          </dd>
        </div>
        <div>
          <dt>Last room update</dt>
          <dd>{lastSync ? new Date(lastSync).toLocaleTimeString() : '—'}</dd>
        </div>
        <div>
          <dt>Revision</dt>
          <dd>{playback?.revision ?? '—'}</dd>
        </div>
      </dl>
      {!ready && (
        <p>
          {playback?.mediaId
            ? 'Select the same local video again to follow the room.'
            : 'Sync becomes available once a local video matches the room.'}
        </p>
      )}
      <button
        className="button"
        disabled={busy || !connected || !ready}
        onClick={request}
      >
        Sync now
      </button>
      <p role="status">{feedback}</p>
    </Panel>
  )
}
