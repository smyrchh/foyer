import { Check } from 'lucide-react'
import { memo } from 'react'
import type {
  RoomSnapshot,
  MediaState,
  SubtitleState,
  SubtitleStatus,
} from '@afterhours/contracts'
import { mediaStatusText, type LocalStatus } from './readiness'

type Props = {
  room: RoomSnapshot
  mediaState: MediaState | null
  subtitleState: SubtitleState | null
  subtitleStatus: SubtitleStatus
  localStatus: LocalStatus
  file: File | null
  isHost: boolean
  hostChanged: boolean
  connected: boolean
}

// Avoid re-rendering names and publishing presence on every decoder time update.
export default memo(function RoomReadiness({
  room,
  mediaState,
  subtitleState,
  subtitleStatus,
  localStatus,
  file,
  isHost,
  hostChanged,
  connected,
}: Props) {
  const currentMedia = mediaState?.media
  const ready = room.participants.filter(
    (p) =>
      p.online &&
      mediaState?.participants.some(
        (item) => item.userId === p.userId && item.status === 'ready',
      ),
  ).length
  return (
    <div className="watch-lower-row">
      <div className="watch-participants">
        <h3>
          {currentMedia && connected ? (
            <span aria-live="polite">
              {ready} of {room.participants.length} ready
            </span>
          ) : (
            'In this room'
          )}
        </h3>
        {hostChanged && (
          <p className="presence-hint" role="status">
            {isHost
              ? 'You now control playback.'
              : 'Playback is now controlled by ' +
                (room.participants.find((p) => p.isHost)?.username ??
                  'the new host') +
                '.'}
          </p>
        )}
        {room.participants.length === 1 && (
          <p className="presence-hint">
            Share the invite link to bring someone in.
          </p>
        )}
        <ul className="participant-list">
          {room.participants.map((participant) => {
            const readiness =
              mediaState?.participants.find(
                (item) => item.userId === participant.userId,
              )?.status ?? 'waiting'
            const subtitleReadiness =
              subtitleState?.participants.find(
                (item) => item.userId === participant.userId,
              )?.status ?? 'waiting'
            return (
              <li key={participant.userId}>
                <span className="participant-avatar">
                  {Array.from(participant.username)[0].toUpperCase()}
                </span>
                <span>
                  {participant.username}
                  <small>
                    {!connected
                      ? 'Presence unavailable'
                      : !participant.online
                        ? 'Reconnecting'
                        : 'Online'}
                    {connected &&
                      participant.online &&
                      currentMedia &&
                      ' · Video ' + mediaStatusText(readiness)}
                    {connected &&
                      participant.online &&
                      subtitleState?.subtitle &&
                      ' · Subtitles ' + subtitleReadiness}
                  </small>
                </span>
                {participant.isHost && <b className="host-badge">HOST</b>}
                {connected &&
                  participant.online &&
                  currentMedia &&
                  readiness === 'ready' && (
                    <Check
                      className="ready-check"
                      size={15}
                      aria-label="Video ready"
                    />
                  )}
              </li>
            )
          })}
        </ul>
      </div>
      {(currentMedia || localStatus !== 'waiting') && (
        <div className="local-readiness" aria-live="polite">
          <span className={`readiness-dot ${localStatus}`} />
          <div>
            <strong>{mediaStatusText(localStatus)}</strong>
            <small>
              {localStatus === 'ready'
                ? 'Your local copy matches the room.'
                : localStatus === 'mismatch'
                  ? 'Choose the same video copy as the host.'
                  : localStatus === 'unsupported'
                    ? 'Try an MP4 or WebM supported by this browser.'
                    : localStatus === 'checking'
                      ? 'Reading metadata and a small file sample.'
                      : currentMedia
                        ? 'Open a matching copy or request one when available.'
                        : isHost
                          ? 'Choose a video to start watching.'
                          : 'You’ll need a matching local file.'}
              {(subtitleState?.subtitle || subtitleStatus === 'unsupported') &&
                ' · Subtitles ' + subtitleStatus}
            </small>
          </div>
          {file && file.name !== currentMedia?.filename && (
            <span className="ready-file-name" title={file.name}>
              {file.name}
            </span>
          )}
        </div>
      )}
    </div>
  )
})
