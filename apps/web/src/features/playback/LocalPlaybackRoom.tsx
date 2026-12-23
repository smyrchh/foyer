import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import {
  Activity,
  Captions,
  ChevronDown,
  FolderOpen,
  Maximize,
  PanelsTopLeft,
  PictureInPicture2,
  Sun,
  Trash2,
} from 'lucide-react'
import { can } from '@foyer/contracts'
import type {
  RoomSnapshot,
  SubtitleState,
  SubtitleStatus,
} from '@foyer/contracts'
import type { RoomSocket } from '../../lib/room-socket'
import {
  MediaPlayerShell,
  MediaTimeline,
  SyncIndicator,
  TransportControls,
  VolumeControl,
} from '../../components/media/Controls'
import Commands, { Panel, type Action } from '../../components/ui/Commands'
import { MediaTransfer, useLibraryTarget } from '../transfers/integration'
import AmbientVideoGlow from './AmbientVideoGlow'
import Tracks from './engine/Tracks'
import { fingerprintFile, mismatchReason } from './media'
import './playback.css'
import { ProgressiveStatus } from './ProgressiveStatus'
import { mediaStatusText } from './readiness'
import RoomReadiness from './RoomReadiness'
import SubtitleControls, { type CaptionActions } from './SubtitleControls'
import SyncInsights from './SyncInsights'
import { useBufferReports } from './useBufferReports'
import { useMediaSource } from './useMediaSource'
import { usePlaybackSync, type MediaSyncBridge } from './usePlaybackSync'

type Props = {
  roomId: string
  userId: string
  room: RoomSnapshot
  socket: RoomSocket
  active?: boolean
  roomActions?: Action[]
  onFocusModeChange?: (active: boolean) => void
}

function formatTime(seconds: number) {
  const safe = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`
}

export default function LocalPlaybackRoom({
  roomId,
  userId,
  room,
  socket,
  active = true,
  roomActions = [],
  onFocusModeChange,
}: Props) {
  const maySelect = can(room, userId, 'video')
  const mayRemove = can(room, userId, 'removeVideo')
  const mayPlay = can(room, userId, 'play')
  const maySeek = can(room, userId, 'seek')

  const previousHost = useRef(room.hostUserId)
  const [hostChanged, setHostChanged] = useState(false)
  useEffect(() => {
    if (previousHost.current !== room.hostUserId) setHostChanged(true)
    previousHost.current = room.hostUserId
  }, [room.hostUserId])

  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')
  const [subtitleState, setSubtitleState] = useState<SubtitleState | null>(null)
  const [subtitleStatus, setSubtitleStatus] =
    useState<SubtitleStatus>('skipped')
  const [subtitleTrack, setSubtitleTrack] = useState<{
    src: string
    label: string
    language: string
    enabled: boolean
  } | null>(null)

  const onSubtitleStatus = useCallback(
    (status: SubtitleStatus) => setSubtitleStatus(status),
    [],
  )
  const onSubtitleRoomState = useCallback(
    (state: SubtitleState) => setSubtitleState(state),
    [],
  )
  const onSubtitleTrack = useCallback(
    (track: typeof subtitleTrack) => setSubtitleTrack(track),
    [],
  )
  const onClearSubtitleState = useCallback(() => setSubtitleState(null), [])

  const videoRef = useRef<HTMLVideoElement>(null)
  const shell = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDialogElement>(null)
  const captions = useRef<CaptionActions>(null)
  const hideTimer = useRef<number>()
  const mediaBridgeRef = useRef<MediaSyncBridge | null>(null)

  const [cinema, setCinema] = useState(false)
  const [ambient, setAmbient] = useState(
    () => localStorage.getItem('afterhours.video.ambient') !== 'off',
  )
  const [awake, setAwake] = useState(true)
  const [insights, setInsights] = useState(false)
  const [full, setFull] = useState(false)

  useEffect(() => {
    const update = () => setFull(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', update)
    return () => document.removeEventListener('fullscreenchange', update)
  }, [])

  useLayoutEffect(() => {
    if (!active) {
      setCinema(false)
      setInsights(false)
    }
  }, [active])

  // Promote the existing stage to the browser top layer. Moving the video
  // into a portal here would replace the decoder and its native text tracks.
  useLayoutEffect(() => {
    const node = stage.current!
    if (!cinema || !node.showModal) return
    node.close()
    node.showModal()
    shell.current?.focus({ preventScroll: true })
    return () => {
      node.close()
      node.open = true
    }
  }, [cinema])

  useEffect(() => {
    onFocusModeChange?.(cinema || full)
    if (!cinema) return
    const onEscape = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        !document.fullscreenElement &&
        !document.querySelector('.room-panel[open]') &&
        !e.defaultPrevented
      ) {
        e.preventDefault()
        setCinema(false)
      }
    }
    window.addEventListener('keydown', onEscape)
    return () => window.removeEventListener('keydown', onEscape)
  }, [cinema, full, onFocusModeChange])

  useEffect(() => () => onFocusModeChange?.(false), [onFocusModeChange])
  useEffect(() => () => window.clearTimeout(hideTimer.current), [])

  const wake = useCallback(() => {
    setAwake(true)
    window.clearTimeout(hideTimer.current)
    hideTimer.current = window.setTimeout(() => setAwake(false), 2800)
  }, [])

  const onResetUiOnRelease = useCallback(() => {
    window.clearTimeout(hideTimer.current)
    setAwake(true)
    setInsights(false)
  }, [])

  const onResetSubtitles = useCallback(() => {
    setSubtitleTrack(null)
    setSubtitleStatus('skipped')
  }, [])

  function toggleAmbient() {
    const next = !ambient
    setAmbient(next)
    try {
      localStorage.setItem('afterhours.video.ambient', next ? 'on' : 'off')
    } catch {
      /* Optional local preference. */
    }
  }

  async function fullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await shell.current?.requestFullscreen()
    } catch {
      setError('Fullscreen is unavailable in this browser.')
    }
  }

  async function pictureInPicture() {
    try {
      if (document.pictureInPictureElement)
        await document.exitPictureInPicture()
      else await videoRef.current?.requestPictureInPicture()
    } catch {
      setError('Picture-in-picture is unavailable for this video.')
    }
  }

  const playbackSync = usePlaybackSync({
    roomId,
    roomParticipantsCount: room.participants.length,
    socket,
    videoRef,
    mayPlay,
    maySeek,
    mayRemove,
    mediaBridgeRef,
    onClearSubtitleState,
    onWake: wake,
    onError: setError,
  })

  const mediaSource = useMediaSource({
    roomId,
    userId,
    socket,
    maySelect,
    videoRef,
    mediaState: playbackSync.mediaState,
    mediaStateRef: playbackSync.mediaStateRef,
    playbackRef: playbackSync.playbackRef,
    hydratedRef: playbackSync.hydratedRef,
    clockOffsetRef: playbackSync.clockOffsetRef,
    retiredSessionsRef: playbackSync.retiredSessionsRef,
    removalRef: playbackSync.removalRef,
    mediaBridgeRef,
    invalidatePlay: playbackSync.invalidatePlay,
    resetPlaybackRefs: playbackSync.resetPlaybackRefs,
    applyCurrentPlayback: playbackSync.applyCurrentPlayback,
    acceptSelectedMedia: playbackSync.acceptSelectedMedia,
    sendSnapshot: playbackSync.manual.sendSnapshot,
    finishSync: playbackSync.manual.finish,
    markSeekDeferred: playbackSync.markSeekDeferred,
    setPlayerStatus: playbackSync.setPlayerStatus,
    setCurrentTime: playbackSync.setCurrentTime,
    setError,
    setDragging,
    onResetSubtitles,
    onResetUiOnRelease,
  })

  const {
    file,
    objectUrl,
    localMetadata,
    localStatus,
    source,
    bufferedTo,
    processingMessage,
    nativeMkv,
    localGeneration,
    watching,
    inputRef,
    chooseFile,
    removeLocal,
    startWatching,
    joinPlayback,
    onMetadataLoaded,
    onVideoError,
    onVideoProgress,
    cancelProcessing,
    reloadLocalVideo,
    currentMedia,
    localIsReady,
    duration,
    canPlay,
  } = mediaSource

  const {
    mediaState,
    mediaStateRef,
    playback,
    clockOffsetRef,
    playerStatus,
    currentTime,
    autoplayBlocked,
    playFailure,
    roundTrip,
    lastSync,
    removing,
    confirmId,
    setConfirmId,
    manual,
    sendPlaybackCommand,
    requestedPosition,
    togglePlayback,
    enablePlayback,
    onDecoderEvent,
    removeShared,
    requestRemove,
    resetDecoderTiming,
    onSeekStart,
    onSeekCancel,
    onSeekCommit,
    onVideoEnded,
    checkManualSync,
  } = playbackSync

  useLibraryTarget('video', (picked) => chooseFile(picked))

  useBufferReports(
    socket,
    videoRef,
    playback,
    localIsReady,
    !!watching,
    room.policy !== 'independent',
  )

  useEffect(() => {
    checkManualSync(localIsReady, duration)
  }, [checkManualSync, localIsReady, duration, currentTime, lastSync])

  const videoTransfer = currentMedia && (
    <MediaTransfer
      asset={{
        key: currentMedia.mediaId,
        kind: 'video',
        title: currentMedia.filename,
        duration: currentMedia.durationSeconds,
        fingerprint: currentMedia.fingerprint,
        watch:
          !localIsReady &&
          currentMedia.mimeType === 'video/mp4' &&
          /Chrome\//.test(navigator.userAgent) &&
          !/Mobile|Android/.test(navigator.userAgent) &&
          globalThis.MediaSource
            ? startWatching
            : undefined,
        file: localIsReady && file ? file : undefined,
        open: async (received) => {
          const sameSize = currentMedia.sizeBytes === received.size
          const fingerprint = sameSize ? await fingerprintFile(received) : null
          if (currentMedia.mediaId !== mediaStateRef.current?.media?.mediaId)
            return
          if (!sameSize)
            return setError(
              'File sizes differ. Request the current room video again.',
            )
          if (currentMedia.fingerprint !== fingerprint)
            return setError(
              'The sampled file contents differ. Request the current room video again.',
            )
          await chooseFile(received)
        },
      }}
    />
  )

  const readyToControl =
    mayPlay && localIsReady && socket.connected && !removing

  const emptyStatus = !mediaState
    ? 'Syncing room…'
    : maySelect
      ? 'No video selected'
      : 'Waiting for the host'
  const removeLabel = mayRemove
    ? 'Remove video from room'
    : 'Remove local video'
  const showRemove = mayRemove
    ? !!currentMedia
    : !!(file || processingMessage || watching)

  function playbackSummary() {
    if (!socket.connected) return 'Reconnecting…'
    if (removing) return 'Removing video…'
    if (processingMessage) return processingMessage
    if (!currentMedia && localStatus === 'waiting') return emptyStatus
    if (localStatus === 'checking' && !localMetadata)
      return 'Checking local file…'
    if (!localIsReady) return mediaStatusText(localStatus)
    if (autoplayBlocked) return 'Tap to enable playback'
    if (playFailure) return 'Playback failed'
    if (playerStatus === 'seeking')
      return (videoRef.current?.readyState ?? 0) < 2
        ? 'Buffering locally'
        : 'Seeking locally…'
    if (playerStatus === 'waiting') return 'Buffering locally'
    if (playerStatus === 'ended') return 'Playback ended'
    if (playback?.buffering) return 'Waiting for viewers to buffer'
    if (!playback?.isPlaying) return 'Room paused'
    return playerStatus === 'playing'
      ? 'Following room playback'
      : 'Starting playback…'
  }
  const statusText = playbackSummary()

  const actions: Action[] = []
  if (readyToControl) {
    actions.push({
      group: 'Playback',
      label: playback?.isPlaying ? 'Pause' : 'Play',
      key: ' ',
      run: togglePlayback,
    })
  }
  if (maySeek && localIsReady && socket.connected && !removing) {
    for (const delta of [-5, 5])
      actions.push({
        group: 'Playback',
        label: delta < 0 ? 'Seek backward 5 seconds' : 'Seek forward 5 seconds',
        key: delta < 0 ? 'ArrowLeft' : 'ArrowRight',
        run: () => {
          if (videoRef.current)
            void sendPlaybackCommand(
              'seek',
              Math.max(
                0,
                Math.min(duration, requestedPosition(videoRef.current) + delta),
              ),
            )
        },
      })
  }
  if (objectUrl)
    actions.push({
      group: 'Playback',
      label: 'Mute / unmute',
      key: 'm',
      run: () => {
        const video = videoRef.current
        if (video) video.muted = !video.muted
      },
    })
  if (!full)
    actions.push({
      group: 'Display',
      label: cinema ? 'Exit focus mode' : 'Focus mode',
      key: 'v',
      run: () => setCinema((v) => !v),
    })
  if (document.fullscreenEnabled)
    actions.push({
      group: 'Display',
      label: full ? 'Exit fullscreen' : 'Fullscreen',
      key: 'f',
      run: fullscreen,
    })
  if (subtitleTrack && objectUrl)
    actions.push(
      {
        group: 'Subtitles',
        label: subtitleTrack.enabled ? 'Disable captions' : 'Enable captions',
        key: 'c',
        run: () => captions.current?.toggle(),
      },
      {
        group: 'Subtitles',
        label: 'Move subtitles earlier · 0.25 s',
        key: '[',
        run: () => captions.current?.adjust(-0.25),
      },
      {
        group: 'Subtitles',
        label: 'Move subtitles later · 0.25 s',
        key: ']',
        run: () => captions.current?.adjust(0.25),
      },
    )
  actions.push({
    group: 'Sync',
    label: 'Open sync insights',
    run: () => setInsights(true),
  })
  if (localIsReady && socket.connected && !manual.busy)
    actions.push({
      group: 'Sync',
      label: 'Sync now',
      run: () => {
        setInsights(true)
        manual.request()
      },
    })
  if (!cinema && !full) actions.push(...roomActions)

  return (
    <MediaPlayerShell
      className="watch-room"
      aria-label="Local video watch room"
    >
      <div className="watch-heading">
        <div>
          <h2 title={currentMedia?.filename}>
            {currentMedia ? currentMedia.filename : 'Choose a film to begin'}
          </h2>
          <p className="watch-subtitle">
            {currentMedia
              ? `${currentMedia.mimeType === 'video/x-matroska' ? 'MKV' : currentMedia.mimeType.replace('video/', '').toUpperCase()} · ${formatTime(currentMedia.durationSeconds)}`
              : ''}
          </p>
        </div>
      </div>

      <div className={`film-stage-frame${cinema ? ' is-cinema' : ''}`}>
        {active && ambient && objectUrl && !cinema && !full && (
          <AmbientVideoGlow video={videoRef} active={ambient && !cinema} />
        )}
        <dialog
          open
          ref={stage}
          className="film-window"
          aria-label="Watch"
          onCancel={(event) => {
            event.preventDefault()
            setCinema(false)
          }}
        >
          <div
            ref={shell}
            tabIndex={0}
            role="group"
            aria-label="Video player. Press question mark for keyboard shortcuts."
            className={`film-shell ${!objectUrl ? 'is-idle' : ''} ${cinema ? 'cinema' : ''} ${!awake && playerStatus === 'playing' ? 'controls-asleep' : ''}`}
            onPointerMove={wake}
            onPointerDown={wake}
            onFocus={wake}
            onKeyDown={wake}
          >
            {watching && (
              <ProgressiveStatus
                state={playback}
                offset={clockOffsetRef.current}
                task={watching}
                video={videoRef}
                duration={duration}
                joined={localIsReady}
                join={joinPlayback}
                stop={removeLocal}
              />
            )}
            <div
              className={`video-stage${dragging ? ' is-dragging' : ''}${!objectUrl ? ' is-empty' : ''}`}
              onDragOver={(event) => {
                event.preventDefault()
                setDragging(true)
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault()
                setDragging(false)
                void chooseFile(event.dataTransfer.files[0])
              }}
            >
              {objectUrl ? (
                <video
                  ref={videoRef}
                  src={objectUrl}
                  playsInline
                  preload="auto"
                  onLoadedMetadata={(event) => void onMetadataLoaded(event)}
                  onLoadStart={(event) => {
                    if (
                      event.currentTarget.src !==
                      mediaSource.objectUrlRef.current
                    )
                      return
                    resetDecoderTiming()
                  }}
                  onSeeking={onDecoderEvent}
                  onSeeked={onDecoderEvent}
                  onWaiting={onDecoderEvent}
                  onStalled={onDecoderEvent}
                  onSuspend={onDecoderEvent}
                  onLoadedData={onDecoderEvent}
                  onCanPlay={onDecoderEvent}
                  onCanPlayThrough={onDecoderEvent}
                  onPlaying={onDecoderEvent}
                  onPlay={onDecoderEvent}
                  onPause={onDecoderEvent}
                  onEmptied={onDecoderEvent}
                  onTimeUpdate={onDecoderEvent}
                  onProgress={onVideoProgress}
                  onEnded={onVideoEnded}
                  onError={onVideoError}
                >
                  {subtitleTrack && (
                    <track
                      key={subtitleTrack.src}
                      kind="subtitles"
                      src={subtitleTrack.src}
                      srcLang={subtitleTrack.language}
                      label={subtitleTrack.label}
                      default={subtitleTrack.enabled}
                      onLoad={(event) => {
                        event.currentTarget.track.mode = subtitleTrack.enabled
                          ? 'showing'
                          : 'disabled'
                      }}
                    />
                  )}
                </video>
              ) : (
                <div className="video-empty-state">
                  <svg
                    className="film-mark"
                    width="56"
                    height="44"
                    viewBox="0 0 28 22"
                    aria-hidden="true"
                    shapeRendering="crispEdges"
                  >
                    <path
                      fill="currentColor"
                      fillRule="evenodd"
                      d="M2 1h24v2h2v14h-2v2H2v-2H0V3h2zm1 3v12h22V4zM6 20h16v2H6z"
                    />
                    <path
                      fill="var(--accent)"
                      d="M11 6h2v1h2v1h2v1h2v2h-2v1h-2v1h-2v1h-2z"
                    />
                  </svg>
                  <strong>
                    {currentMedia
                      ? 'Bring your copy'
                      : maySelect
                        ? 'Drop a film here'
                        : 'Waiting for the host'}
                  </strong>
                  <span>
                    {currentMedia
                      ? currentMedia.filename
                      : maySelect
                        ? 'MP4, WebM or compatible MKV. Sharing is optional.'
                        : 'You can check your local copy while you wait.'}
                  </span>
                  <button
                    className="button"
                    disabled={removing || !!processingMessage}
                    onClick={() => inputRef.current?.click()}
                  >
                    <FolderOpen size={16} />
                    {maySelect ? 'Choose a video' : 'Choose your copy'}
                  </button>
                  {videoTransfer}
                </div>
              )}
              {objectUrl &&
                (playerStatus === 'loading' ||
                  playerStatus === 'waiting' ||
                  playerStatus === 'seeking') && (
                  <div className="player-status" role="status">
                    {playerStatus === 'loading'
                      ? 'Loading video…'
                      : playerStatus === 'seeking'
                        ? 'Seeking…'
                        : 'Buffering…'}
                  </div>
                )}
              <input
                ref={inputRef}
                className="visually-hidden"
                tabIndex={-1}
                type="file"
                accept="video/mp4,video/webm,video/x-matroska,.mp4,.webm,.mkv"
                aria-label={
                  maySelect
                    ? 'Choose or replace local video'
                    : 'Choose your local copy'
                }
                onChange={(event) => {
                  void chooseFile(event.target.files?.[0])
                  event.currentTarget.value = ''
                }}
              />
            </div>

            <div className="player-controls">
              {objectUrl && (
                <>
                  <div className="player-buttons">
                    {mayPlay ? (
                      <TransportControls
                        playing={!!playback?.isPlaying}
                        disabled={!readyToControl}
                        onToggle={togglePlayback}
                      />
                    ) : (
                      <span className="viewer-control-note">
                        Host controls playback
                      </span>
                    )}
                  </div>
                  <MediaTimeline
                    position={currentTime}
                    duration={duration}
                    disabled={
                      !maySeek || !localIsReady || !socket.connected || removing
                    }
                    onSeekStart={onSeekStart}
                    onSeekCancel={onSeekCancel}
                    onSeek={onSeekCommit}
                  />
                  <VolumeControl
                    key={objectUrl}
                    element={videoRef}
                    disabled={!objectUrl}
                  />
                </>
              )}
              <div className="screen-controls">
                {objectUrl && subtitleTrack && (
                  <button
                    type="button"
                    aria-label="Toggle captions"
                    title="Toggle captions (C)"
                    aria-pressed={subtitleTrack.enabled}
                    onClick={() => captions.current?.toggle()}
                  >
                    <Captions />
                  </button>
                )}
                {showRemove && (
                  <button
                    type="button"
                    title={removeLabel}
                    aria-label={removeLabel}
                    disabled={
                      removing ||
                      (mayRemove &&
                        (!socket.connected || !playback?.serverSessionId))
                    }
                    onClick={() => {
                      if (!mayRemove) return removeLocal()
                      if (!currentMedia) return
                      requestRemove(currentMedia.mediaId)
                    }}
                  >
                    <Trash2 />
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Ambient light"
                  title="Ambient light"
                  aria-pressed={ambient}
                  onClick={toggleAmbient}
                >
                  <Sun />
                </button>
                <button
                  type="button"
                  aria-label="Focus mode"
                  title="Focus mode (V)"
                  disabled={full}
                  aria-pressed={cinema}
                  onClick={() => setCinema(!cinema)}
                >
                  <PanelsTopLeft />
                </button>
                <button
                  aria-label="Sync insights"
                  title="Sync insights"
                  onClick={() => setInsights(true)}
                >
                  <Activity />
                </button>
                {active && <Commands actions={actions} />}
                {objectUrl && document.pictureInPictureEnabled && (
                  <button
                    type="button"
                    title="Picture-in-picture"
                    aria-label="Picture-in-picture"
                    disabled={!objectUrl}
                    onClick={() => void pictureInPicture()}
                  >
                    <PictureInPicture2 />
                  </button>
                )}
                {document.fullscreenEnabled && (
                  <button
                    type="button"
                    title="Fullscreen (F)"
                    aria-label="Fullscreen"
                    onClick={() => void fullscreen()}
                  >
                    <Maximize />
                  </button>
                )}
              </div>
            </div>
            {confirmId && mayRemove && confirmId === currentMedia?.mediaId && (
              <Panel
                title="Remove video from room?"
                close={() => setConfirmId(null)}
              >
                <p>
                  Playback and subtitles will stop for everyone. Your files stay
                  on your devices.
                </p>
                <div className="removal-actions">
                  <button
                    className="button secondary-button"
                    onClick={() => setConfirmId(null)}
                  >
                    Cancel
                  </button>
                  <button
                    className="button"
                    onClick={() => removeShared(confirmId)}
                  >
                    Remove for everyone
                  </button>
                </div>
              </Panel>
            )}
            {insights && (
              <SyncInsights
                close={() => setInsights(false)}
                video={videoRef}
                playback={playback}
                offset={clockOffsetRef.current}
                lastSync={lastSync}
                roundTrip={roundTrip}
                connected={socket.connected}
                ready={localIsReady}
                decoder={playerStatus}
                status={statusText}
                request={manual.request}
                feedback={manual.feedback}
                busy={manual.busy}
              />
            )}
            <div className="decoder-notices">
              {removing && <div role="status">Removing video…</div>}
              {objectUrl &&
                !processingMessage &&
                localStatus === 'checking' &&
                canPlay && (
                  <div role="status">
                    {localMetadata
                      ? currentMedia || maySelect
                        ? 'Matching room video…'
                        : 'Waiting for the host'
                      : 'Calculating file fingerprint…'}
                  </div>
                )}
              {localStatus === 'mismatch' && localMetadata && currentMedia && (
                <div role="alert">
                  {mismatchReason(localMetadata, currentMedia)} Choose the same
                  copy as the host or request the room video.
                  <button onClick={() => inputRef.current?.click()}>
                    Choose another file
                  </button>
                </div>
              )}
              {processingMessage && (
                <div role="status">
                  {processingMessage}
                  <button onClick={cancelProcessing}>Cancel processing</button>
                </div>
              )}
              {source &&
                file &&
                playerStatus === 'error' &&
                !processingMessage &&
                !nativeMkv && (
                  <button
                    className="button"
                    onClick={() => void chooseFile(file, true, source.audioId)}
                  >
                    Retry local playback
                  </button>
                )}
              {nativeMkv &&
                file &&
                objectUrl &&
                !processingMessage &&
                (playerStatus === 'seeking' ||
                  playerStatus === 'waiting' ||
                  playerStatus === 'error') && (
                  <button
                    className="button secondary-button"
                    onClick={() => void chooseFile(file, true)}
                  >
                    Remux MKV locally
                  </button>
                )}
              {(playerStatus === 'seeking' || playerStatus === 'waiting') &&
                localIsReady && (
                  <button className="button" onClick={reloadLocalVideo}>
                    Reload local video
                  </button>
                )}
              {playFailure && (
                <div role="alert">
                  {playFailure}{' '}
                  <button onClick={enablePlayback}>Retry playback</button>
                </div>
              )}
              {autoplayBlocked && (
                <div className="playback-notice" role="status">
                  <span>
                    Your browser needs a tap before it can start this video.
                  </span>
                  <button className="button" onClick={enablePlayback}>
                    Enable playback
                  </button>
                </div>
              )}
              {error && (
                <p
                  className={
                    error.includes('copied') ? 'success' : 'error watch-error'
                  }
                  role={error.includes('copied') ? 'status' : 'alert'}
                >
                  {error}
                </p>
              )}
            </div>
          </div>
        </dialog>
      </div>
      <div className="film-tools">
        <button
          className="sync-summary"
          aria-label="Open sync insights"
          title="Sync insights and manual resync"
          onClick={() => setInsights(true)}
        >
          <Activity size={16} />
          <SyncIndicator>{statusText}</SyncIndicator>
          <ChevronDown size={14} />
        </button>

        {playback?.buffering && mayPlay && (
          <button
            onClick={() =>
              void sendPlaybackCommand('pause', playback.positionSeconds)
            }
          >
            Stay paused
          </button>
        )}
        {objectUrl && videoTransfer}
        {objectUrl && (
          <button
            disabled={removing}
            className="button replace-button"
            onClick={() => inputRef.current?.click()}
          >
            {maySelect
              ? currentMedia
                ? 'Replace video'
                : 'Choose video'
              : 'Choose my file'}
          </button>
        )}
      </div>

      {source && file && (
        <Tracks
          source={source}
          bufferedTo={bufferedTo ? formatTime(bufferedTo) : undefined}
          busy={!!processingMessage}
          onSelect={(id) => void chooseFile(file, true, id)}
        />
      )}
      <details
        className="caption-settings"
        hidden={!currentMedia || !localIsReady}
      >
        <summary>
          <span>Subtitles &amp; appearance</span>
          {subtitleState?.subtitle &&
            !subtitleTrack &&
            subtitleStatus !== 'skipped' && (
              <small> · Select your local subtitle file</small>
            )}
        </summary>
        <SubtitleControls
          key={localGeneration}
          embedded={
            localIsReady && file && source
              ? { file, tracks: source.info.captions }
              : undefined
          }
          controls={captions}
          roomId={roomId}
          userId={userId}
          mediaId={currentMedia?.mediaId ?? null}
          isHost={can(room, userId, 'subtitles')}
          socket={socket}
          videoRef={videoRef}
          onStatus={onSubtitleStatus}
          onTrack={onSubtitleTrack}
          onRoomState={onSubtitleRoomState}
        />
      </details>
      <RoomReadiness
        room={room}
        mediaState={mediaState}
        subtitleState={subtitleState}
        subtitleStatus={subtitleStatus}
        localStatus={localStatus}
        file={file}
        isHost={room.hostUserId === userId}
        hostChanged={hostChanged}
        connected={socket.connected}
      />
      {dragging && (
        <div className="drop-hint">Drop your video to select it</div>
      )}
    </MediaPlayerShell>
  )
}
