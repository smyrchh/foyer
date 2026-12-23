import { useImperativeHandle, type RefObject } from 'react'
import type { SubtitleState, SubtitleStatus } from '@foyer/contracts'
import type { RoomSocket } from '../../lib/room-socket'
import { MediaTransfer } from '../transfers/integration'
import type { Caption } from './engine/plan'
import { useSubtitles, type SubtitleTrackView } from './useSubtitles'

export type CaptionActions = {
  toggle: () => void
  adjust: (delta: number) => void
}

type Props = {
  embedded?: { file: File; tracks: Caption[] }
  controls?: RefObject<CaptionActions>
  roomId: string
  userId: string
  mediaId: string | null
  isHost: boolean
  socket: RoomSocket
  videoRef: RefObject<HTMLVideoElement | null>
  onStatus: (status: SubtitleStatus) => void
  onTrack: (track: SubtitleTrackView | null) => void
  onRoomState: (state: SubtitleState) => void
}

export default function SubtitleControls({
  embedded,
  controls,
  roomId,
  userId,
  mediaId,
  isHost,
  socket,
  videoRef,
  onStatus,
  onTrack,
  onRoomState,
}: Props) {
  const {
    track,
    trackUrl,
    sharingFile,
    localStatus,
    myStatus,
    selectedName,
    offsetSeconds,
    offsetLabel,
    enabled,
    color,
    setColor,
    fontSize,
    setFontSize,
    appearance,
    setAppearance,
    busy,
    problem,
    setProblem,
    reading,
    style,
    inputRef,
    publishSubtitle,
    readEmbedded,
    chooseFile,
    skipSubtitles,
    toggleCaptions,
    adjustOffset,
    resetOffset,
    cancelExtraction,
  } = useSubtitles({
    embedded,
    roomId,
    userId,
    mediaId,
    isHost,
    socket,
    videoRef,
    onStatus,
    onTrack,
    onRoomState,
  })

  useImperativeHandle(controls, () => ({
    toggle: toggleCaptions,
    adjust: adjustOffset,
  }))

  return (
    <section
      className="subtitle-settings"
      aria-label="Subtitle settings"
      style={style}
    >
      {track && (
        <MediaTransfer
          asset={{
            key: track.subtitleId,
            fingerprint: track.fingerprint,
            kind: 'subtitle',
            title: track.filename,
            file: localStatus === 'ready' ? sharingFile : undefined,
            open: (received) => chooseFile(received, track),
          }}
        />
      )}
      <div className="subtitle-heading">
        <div>
          <h3>
            Subtitles{' '}
            <span className={`subtitle-status ${localStatus}`}>
              {trackUrl && !enabled
                ? 'Off on this device'
                : !track && localStatus === 'skipped'
                  ? 'Optional'
                  : localStatus}
            </span>
          </h3>
          <p>
            {selectedName}
            {track?.language ? ` · ${track.language}` : ''}
          </p>
        </div>
        <div className="subtitle-actions">
          {!!embedded?.tracks.length && (
            <>
              <select
                className="embedded-track"
                aria-label="Embedded subtitles"
                value=""
                disabled={reading || busy || !mediaId}
                onChange={(e) => void readEmbedded(Number(e.target.value))}
              >
                <option value="" disabled>
                  {reading ? 'Reading local cues…' : 'Embedded subtitles'}
                </option>
                {embedded.tracks.map((t) => (
                  <option key={t.id} value={t.id} disabled={!t.supported}>
                    {[
                      t.id,
                      t.name,
                      t.language,
                      t.codec,
                      !t.supported && 'Use external SRT/VTT',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </option>
                ))}
              </select>
              {reading && !busy && (
                <button type="button" onClick={cancelExtraction}>
                  Cancel extraction
                </button>
              )}
            </>
          )}
          <button
            type="button"
            className="button secondary-button"
            aria-label={enabled ? 'Disable captions' : 'Enable captions'}
            disabled={!trackUrl}
            onClick={toggleCaptions}
          >
            {enabled ? 'Captions on' : 'Captions off'}
          </button>
          <button
            type="button"
            className="button secondary-button"
            aria-label="Choose local SRT or WebVTT subtitle file"
            disabled={!mediaId || busy || reading}
            onClick={() => inputRef.current?.click()}
          >
            {isHost ? 'Select room subtitles' : 'Choose my subtitles'}
          </button>
          <input
            ref={inputRef}
            className="visually-hidden"
            tabIndex={-1}
            type="file"
            accept=".srt,.vtt,application/x-subrip,text/vtt"
            aria-label="Choose local subtitle file"
            onChange={(event) => {
              void chooseFile(event.currentTarget.files?.[0])
              event.currentTarget.value = ''
            }}
          />
          {isHost && track && (
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => void publishSubtitle(null)}
            >
              Remove
            </button>
          )}
          {!isHost && track && myStatus !== 'skipped' && (
            <button
              type="button"
              className="text-button"
              onClick={() => void skipSubtitles()}
            >
              Skip subtitles
            </button>
          )}
        </div>
      </div>
      {problem && (
        <div className="subtitle-error">
          <span role="alert">{problem}</span>
          <button
            type="button"
            className="text-button"
            aria-label="Dismiss subtitle error"
            onClick={() => setProblem('')}
          >
            Dismiss
          </button>
        </div>
      )}
      <div className="subtitle-adjustments">
        <div className="subtitle-offset">
          <span>
            Timing offset <strong>{offsetLabel}</strong>
          </span>
          <button
            type="button"
            aria-label="Move subtitles earlier by 0.25 seconds"
            disabled={offsetSeconds <= -10}
            onClick={() => adjustOffset(-0.25)}
          >
            −
          </button>
          <button
            type="button"
            aria-label="Move subtitles later by 0.25 seconds"
            disabled={offsetSeconds >= 10}
            onClick={() => adjustOffset(0.25)}
          >
            +
          </button>
          <button
            type="button"
            className="text-button"
            disabled={offsetSeconds === 0}
            onClick={resetOffset}
          >
            Reset
          </button>
        </div>
        <label className="subtitle-font-size">
          Caption size
          <input
            type="range"
            min="0.8"
            max="2"
            step="0.1"
            value={fontSize}
            aria-label="Subtitle font size"
            onChange={(event) => setFontSize(Number(event.target.value))}
          />
        </label>
        <label className="subtitle-appearance">
          Caption color
          <select value={color} onChange={(e) => setColor(e.target.value)}>
            <option value="white">White</option>
            <option value="#ffe7a3">Warm yellow</option>
          </select>
        </label>
        <label className="subtitle-appearance">
          Appearance
          <select
            aria-label="Subtitle appearance"
            value={appearance}
            onChange={(event) =>
              setAppearance(
                event.currentTarget.value as 'soft' | 'high-contrast',
              )
            }
          >
            <option value="soft">Soft shadow</option>
            <option value="high-contrast">High contrast</option>
          </select>
        </label>
      </div>
      <p className="subtitle-privacy" role="status">
        {track && !trackUrl && localStatus === 'waiting'
          ? 'Choose the matching track on this device or skip subtitles.'
          : track
            ? 'Share subtitle files only with trusted participants.'
            : embedded && !embedded.tracks.length
              ? 'No embedded tracks. Choose a local SRT or WebVTT file.'
              : 'SRT and WebVTT supported. Share subtitle files only with trusted participants.'}
      </p>
    </section>
  )
}
