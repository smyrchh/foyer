import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type SyntheticEvent,
} from 'react'
import { Check, Film, Play, Pause, Upload } from 'lucide-react'
import type {
  FeatureAck,
  LocalMediaMetadata,
  MediaParticipantStatus,
  MediaState,
  PlaybackState,
  PlaybackSyncResponse,
  RoomSnapshot,
  SubtitleState,
  SubtitleStatus,
} from '@afterhours/contracts'
import type { RoomSocket } from '../../lib/room-socket'
import './playback.css'
import { createFileMetadata, mediaMatches, supportedVideoMime } from './media'
import {
  driftCorrection,
  estimateServerOffset,
  expectedPosition,
  isNewerRevision,
} from './synchronization'
import SubtitleControls from './SubtitleControls'

type Props = {
  roomId: string
  userId: string
  room: RoomSnapshot
  socket: RoomSocket
}

type LocalStatus = 'waiting' | 'checking' | 'ready' | 'mismatch' | 'unsupported'
type PlayerStatus =
  'idle' | 'loading' | 'ready' | 'waiting' | 'stalled' | 'error'

function formatTime(seconds: number) {
  const safe = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`
}

function mediaStatusText(status: MediaParticipantStatus | LocalStatus) {
  switch (status) {
    case 'checking':
      return 'Checking file'
    case 'ready':
      return 'Ready'
    case 'mismatch':
      return 'File mismatch'
    case 'unsupported':
      return 'Unsupported media'
    default:
      return 'Waiting for file'
  }
}

function featureFailure<T>(message: string): FeatureAck<T> {
  return { ok: false, error: { code: 'SERVER_UNAVAILABLE', message } }
}

function selectMedia(
  socket: RoomSocket,
  input: { roomId: string; media: LocalMediaMetadata },
) {
  return new Promise<
    FeatureAck<{ mediaState: MediaState; playback: PlaybackState }>
  >((resolve) => {
    socket
      .timeout(8000)
      .emit('media:select', input, (error, result) =>
        resolve(
          error
            ? featureFailure('The room server did not respond. Try again.')
            : result,
        ),
      )
  })
}

function setMediaReadiness(
  socket: RoomSocket,
  input: {
    roomId: string
    mediaId: string
    status: Exclude<MediaParticipantStatus, 'waiting'>
  },
) {
  return new Promise<FeatureAck<MediaState>>((resolve) => {
    socket
      .timeout(8000)
      .emit('media:ready', input, (error, result) =>
        resolve(
          error
            ? featureFailure('The room server did not respond. Try again.')
            : result,
        ),
      )
  })
}

export default function LocalPlaybackRoom({
  roomId,
  userId,
  room,
  socket,
}: Props) {
  const isHost = room.hostUserId === userId
  const [mediaState, setMediaState] = useState<MediaState | null>(null)
  const [playback, setPlayback] = useState<PlaybackState | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [objectUrl, setObjectUrl] = useState<string | null>(null)
  const [localMetadata, setLocalMetadata] = useState<LocalMediaMetadata | null>(
    null,
  )
  const [localStatus, setLocalStatus] = useState<LocalStatus>('waiting')
  const [playerStatus, setPlayerStatus] = useState<PlayerStatus>('idle')
  const [currentTime, setCurrentTime] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')
  const [autoplayBlocked, setAutoplayBlocked] = useState(false)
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
  const videoRef = useRef<HTMLVideoElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const fileRef = useRef<File | null>(null)
  const objectUrlRef = useRef<string | null>(null)
  const localMetadataRef = useRef<LocalMediaMetadata | null>(null)
  const localStatusRef = useRef<LocalStatus>('waiting')
  const mediaStateRef = useRef<MediaState | null>(null)
  const playbackRef = useRef<PlaybackState | null>(null)
  const clockOffsetRef = useRef(0)
  const lastRevisionRef = useRef(-1)
  const remoteApplyRef = useRef(false)
  const lastReportedRef = useRef('')
  const playerCanPlayRef = useRef(false)
  const preparedSelectionRef = useRef<string | null>(null)
  const preparingSelectionRef = useRef<string | null>(null)
  const codecTimeoutRef = useRef<number | null>(null)

  useEffect(() => {
    fileRef.current = file
  }, [file])
  useEffect(() => {
    objectUrlRef.current = objectUrl
    return () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [objectUrl])
  useEffect(() => {
    localMetadataRef.current = localMetadata
  }, [localMetadata])
  useEffect(() => {
    localStatusRef.current = localStatus
  }, [localStatus])
  useEffect(() => {
    mediaStateRef.current = mediaState
  }, [mediaState])
  useEffect(() => {
    playbackRef.current = playback
  }, [playback])
  useEffect(
    () => () => {
      if (codecTimeoutRef.current !== null)
        window.clearTimeout(codecTimeoutRef.current)
    },
    [],
  )

  const applyRemotePlayback = useCallback(
    (next: PlaybackState) => {
      if (
        next.roomId !== roomId ||
        !isNewerRevision(lastRevisionRef.current, next.revision)
      )
        return
      lastRevisionRef.current = next.revision
      playbackRef.current = next
      setPlayback(next)
      const video = videoRef.current
      const media = mediaStateRef.current?.media
      if (
        !video ||
        !media ||
        next.mediaId !== media.mediaId ||
        localStatusRef.current !== 'ready'
      )
        return

      const expected = Math.min(
        media.durationSeconds,
        Number.isFinite(video.duration)
          ? video.duration
          : media.durationSeconds,
        expectedPosition(next, Date.now() + clockOffsetRef.current),
      )
      const correction = driftCorrection(video.currentTime, expected)
      remoteApplyRef.current = true
      if (
        correction.kind === 'seek' ||
        (!next.isPlaying && correction.kind === 'rate')
      )
        video.currentTime = expected
      if (correction.kind === 'rate' && next.isPlaying) {
        video.playbackRate = correction.playbackRate
        window.setTimeout(() => {
          if (video.isConnected) video.playbackRate = 1
        }, 3000)
      } else {
        video.playbackRate = 1
      }
      if (next.isPlaying) {
        void video.play().then(
          () => setAutoplayBlocked(false),
          () => setAutoplayBlocked(true),
        )
      } else {
        video.pause()
        setAutoplayBlocked(false)
      }
      queueMicrotask(() => {
        remoteApplyRef.current = false
      })
    },
    [roomId],
  )

  const applyCurrentPlayback = useCallback(() => {
    const current = playbackRef.current
    if (!current) return
    lastRevisionRef.current = Math.min(
      lastRevisionRef.current,
      current.revision - 1,
    )
    applyRemotePlayback(current)
  }, [applyRemotePlayback])

  const reconcileLocalFile = useCallback(
    (state: MediaState | null, force = false) => {
      const media = state?.media
      if (!media) return
      const local = localMetadataRef.current
      let status: Exclude<MediaParticipantStatus, 'waiting'> | null = null
      if (local) {
        status = !playerCanPlayRef.current
          ? 'checking'
          : mediaMatches(local, media)
            ? 'ready'
            : 'mismatch'
      } else if (localStatusRef.current === 'unsupported')
        status = 'unsupported'
      if (!status) return

      const reportKey = `${media.mediaId}:${status}`
      localStatusRef.current = status
      setLocalStatus(status)
      if (!force && lastReportedRef.current === reportKey) return
      lastReportedRef.current = reportKey
      void setMediaReadiness(socket, {
        roomId,
        mediaId: media.mediaId,
        status,
      }).then((result) => {
        if (!result.ok) setError(result.error.message)
        else if (status === 'ready') applyCurrentPlayback()
      })
    },
    [applyCurrentPlayback, roomId, socket],
  )

  useEffect(() => {
    const onMediaState = (next: MediaState) => {
      if (next.roomId !== roomId) return
      const oldMediaId = mediaStateRef.current?.media?.mediaId
      if (oldMediaId && next.media?.mediaId !== oldMediaId) {
        localStatusRef.current = localMetadataRef.current
          ? 'checking'
          : 'waiting'
        setLocalStatus(localStatusRef.current)
        lastReportedRef.current = ''
      }
      mediaStateRef.current = next
      setMediaState(next)
    }
    const onPlaybackState = (next: PlaybackState) => applyRemotePlayback(next)
    const onSyncResponse = (response: PlaybackSyncResponse) => {
      if (response.roomId !== roomId) return
      const receivedAt = Date.now()
      clockOffsetRef.current = estimateServerOffset(
        response.clientSentAt,
        response.serverTime,
        receivedAt,
      )
      mediaStateRef.current = response.mediaState
      setMediaState(response.mediaState)
      reconcileLocalFile(response.mediaState)
      applyRemotePlayback(response.playback)
    }
    const onReadiness = (readiness: {
      roomId: string
      userId: string
      status: MediaParticipantStatus
    }) => {
      if (readiness.roomId !== roomId) return
      const current = mediaStateRef.current
      if (!current) return
      const participants = current.participants.filter(
        (item) => item.userId !== readiness.userId,
      )
      const next = {
        ...current,
        participants: [
          ...participants,
          { userId: readiness.userId, status: readiness.status },
        ],
      }
      mediaStateRef.current = next
      setMediaState(next)
    }
    const onRoomError = (roomError: { message: string }) =>
      setError(roomError.message)
    const onRoomJoined = (snapshot: RoomSnapshot) => {
      if (snapshot.roomId === roomId)
        socket.emit('playback:sync', { roomId, clientSentAt: Date.now() })
    }
    const onDisconnect = () => {
      lastReportedRef.current = ''
      if (localMetadataRef.current) {
        localStatusRef.current = 'checking'
        setLocalStatus('checking')
      }
    }
    socket.on('media:state', onMediaState)
    socket.on('media:participant-ready', onReadiness)
    socket.on('playback:state', onPlaybackState)
    socket.on('playback:sync-response', onSyncResponse)
    socket.on('room:error', onRoomError)
    socket.on('room:joined', onRoomJoined)
    socket.on('disconnect', onDisconnect)

    const sync = () =>
      socket.emit('playback:sync', { roomId, clientSentAt: Date.now() })
    sync()
    const interval = window.setInterval(sync, 5000)
    const onVisibility = () => {
      if (document.visibilityState === 'visible') sync()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisibility)
      socket.off('media:state', onMediaState)
      socket.off('media:participant-ready', onReadiness)
      socket.off('playback:state', onPlaybackState)
      socket.off('playback:sync-response', onSyncResponse)
      socket.off('room:error', onRoomError)
      socket.off('room:joined', onRoomJoined)
      socket.off('disconnect', onDisconnect)
    }
  }, [applyRemotePlayback, reconcileLocalFile, roomId, socket])

  useEffect(() => {
    if (isHost || !mediaState?.media) return
    reconcileLocalFile(mediaState)
  }, [isHost, localMetadata, localStatus, mediaState, reconcileLocalFile])

  function chooseFile(selected: File | undefined) {
    if (!selected) return
    const mime = supportedVideoMime(selected)
    // The video element is mounted only after the object URL is set below, so
    // its ref is expected to be null on the first file selection. Let the
    // mounted element's metadata/canplay/error events determine codec support.
    if (!mime) {
      if (codecTimeoutRef.current !== null)
        window.clearTimeout(codecTimeoutRef.current)
      fileRef.current = selected
      setObjectUrl(null)
      objectUrlRef.current = null
      setLocalMetadata(null)
      localMetadataRef.current = null
      setFile(selected)
      setLocalStatus('unsupported')
      setError(
        'This browser cannot play that video format. Choose a browser-compatible MP4 or WebM file.',
      )
      setPlayerStatus('error')
      const currentMedia = mediaStateRef.current?.media
      if (currentMedia) {
        const reportKey = `${currentMedia.mediaId}:unsupported`
        if (lastReportedRef.current !== reportKey) {
          lastReportedRef.current = reportKey
          void setMediaReadiness(socket, {
            roomId,
            mediaId: currentMedia.mediaId,
            status: 'unsupported',
          })
        }
      }
      return
    }
    const url = URL.createObjectURL(selected)
    fileRef.current = selected
    objectUrlRef.current = url
    setFile(selected)
    setObjectUrl(url)
    setLocalMetadata(null)
    localMetadataRef.current = null
    lastReportedRef.current = ''
    setLocalStatus('checking')
    localStatusRef.current = 'checking'
    setPlayerStatus('loading')
    setCurrentTime(0)
    setError('')
    setAutoplayBlocked(false)
    playerCanPlayRef.current = false
    preparedSelectionRef.current = null
    preparingSelectionRef.current = null
    if (codecTimeoutRef.current !== null)
      window.clearTimeout(codecTimeoutRef.current)
    codecTimeoutRef.current = window.setTimeout(() => {
      if (objectUrlRef.current !== url || playerCanPlayRef.current) return
      setPlayerStatus('error')
      setLocalStatus('unsupported')
      localStatusRef.current = 'unsupported'
      setError(
        'The browser could not prepare this video. This MP4/WebM may use an unsupported codec.',
      )
      const media = mediaStateRef.current?.media
      if (media)
        void setMediaReadiness(socket, {
          roomId,
          mediaId: media.mediaId,
          status: 'unsupported',
        })
    }, 15000)
  }

  async function publishPreparedMedia(
    metadata: LocalMediaMetadata,
    selected: File,
    url: string,
  ) {
    if (
      !playerCanPlayRef.current ||
      fileRef.current !== selected ||
      objectUrlRef.current !== url ||
      preparedSelectionRef.current === url ||
      preparingSelectionRef.current === url
    )
      return
    preparingSelectionRef.current = url
    try {
      if (isHost) {
        setLocalStatus('checking')
        localStatusRef.current = 'checking'
        const result = await selectMedia(socket, { roomId, media: metadata })
        if (!result.ok) {
          setError(result.error.message)
          return
        }
        mediaStateRef.current = result.value.mediaState
        setMediaState(result.value.mediaState)
        playbackRef.current = result.value.playback
        setPlayback(result.value.playback)
        lastRevisionRef.current = result.value.playback.revision
        const readiness = await setMediaReadiness(socket, {
          roomId,
          mediaId: result.value.mediaState.media!.mediaId,
          status: 'ready',
        })
        if (!readiness.ok) {
          setError(readiness.error.message)
          return
        }
        mediaStateRef.current = readiness.value
        setMediaState(readiness.value)
        setLocalStatus('ready')
        localStatusRef.current = 'ready'
        preparedSelectionRef.current = url
        applyCurrentPlayback()
      } else {
        preparedSelectionRef.current = url
        reconcileLocalFile(mediaStateRef.current)
      }
    } finally {
      preparingSelectionRef.current = null
    }
  }

  async function onMetadataLoaded(event: SyntheticEvent<HTMLVideoElement>) {
    const video = event.currentTarget
    const selected = fileRef.current
    const url = objectUrlRef.current
    if (!selected || !url || video.src !== url) return
    const mime = supportedVideoMime(selected)
    if (!mime) {
      if (codecTimeoutRef.current !== null)
        window.clearTimeout(codecTimeoutRef.current)
      setLocalStatus('unsupported')
      localStatusRef.current = 'unsupported'
      setPlayerStatus('error')
      setError(
        'This browser could not identify the video format. Choose an MP4 or WebM file.',
      )
      return
    }
    setPlayerStatus('loading')
    setError('')
    try {
      const metadata = await createFileMetadata(selected, video.duration, mime)
      if (fileRef.current !== selected || objectUrlRef.current !== url) return
      localMetadataRef.current = metadata
      setLocalMetadata(metadata)
      if (playerCanPlayRef.current)
        await publishPreparedMedia(metadata, selected, url)
    } catch (cause) {
      setLocalStatus('unsupported')
      localStatusRef.current = 'unsupported'
      setPlayerStatus('error')
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not inspect this video file.',
      )
      const currentMedia = mediaStateRef.current?.media
      if (currentMedia)
        void setMediaReadiness(socket, {
          roomId,
          mediaId: currentMedia.mediaId,
          status: 'unsupported',
        })
    }
  }

  async function sendPlaybackCommand(
    action: 'play' | 'pause' | 'seek',
    positionSeconds: number,
  ) {
    const currentMedia = mediaStateRef.current?.media
    const currentPlayback = playbackRef.current
    if (
      remoteApplyRef.current ||
      !isHost ||
      !currentMedia ||
      !currentPlayback ||
      currentPlayback.mediaId !== currentMedia.mediaId
    )
      return
    const result = await new Promise<FeatureAck<PlaybackState>>((resolve) => {
      socket.timeout(8000).emit(
        'playback:command',
        {
          roomId,
          mediaId: currentMedia.mediaId,
          expectedRevision: currentPlayback.revision,
          action,
          positionSeconds,
        },
        (timeout, response) =>
          resolve(
            timeout
              ? featureFailure('The room server did not respond.')
              : response,
          ),
      )
    })
    if (!result.ok) setError(result.error.message)
    else applyRemotePlayback(result.value)
  }

  function togglePlayback() {
    const video = videoRef.current
    if (!video || localStatusRef.current !== 'ready') return
    const action = video.paused ? 'play' : 'pause'
    if (action === 'play') {
      void video.play().catch(() => setAutoplayBlocked(true))
    }
    void sendPlaybackCommand(action, video.currentTime)
  }

  function enablePlayback() {
    const video = videoRef.current
    const state = playbackRef.current
    const media = mediaStateRef.current?.media
    if (!video || !state || !media || state.mediaId !== media.mediaId) return
    video.currentTime = Math.min(
      media.durationSeconds,
      Number.isFinite(video.duration) ? video.duration : media.durationSeconds,
      expectedPosition(state, Date.now() + clockOffsetRef.current),
    )
    void video.play().then(
      () => setAutoplayBlocked(false),
      () => setAutoplayBlocked(true),
    )
  }

  const currentMedia = mediaState?.media ?? null
  const localIsReady =
    localStatus === 'ready' && !!currentMedia && localMetadata !== null
  const readyToControl = isHost && localIsReady
  const duration =
    localMetadata?.durationSeconds ?? currentMedia?.durationSeconds ?? 0

  return (
    <section className="watch-room" aria-label="Local video watch room">
      <div className="watch-heading">
        <div>
          <p className="eyebrow">THE WATCH ROOM</p>
          <h2>
            {currentMedia ? currentMedia.filename : 'Choose a film to begin'}
          </h2>
          <p className="watch-subtitle">
            {currentMedia
              ? `${currentMedia.mimeType.replace('video/', '').toUpperCase()} · ${formatTime(currentMedia.durationSeconds)}`
              : 'Each person chooses their own local copy. Video files stay on your devices.'}
          </p>
        </div>
      </div>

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
          chooseFile(event.dataTransfer.files[0])
        }}
      >
        {objectUrl ? (
          <video
            ref={videoRef}
            src={objectUrl}
            playsInline
            preload="metadata"
            onLoadedMetadata={(event) => void onMetadataLoaded(event)}
            onLoadStart={() => setPlayerStatus('loading')}
            onCanPlay={() => {
              if (codecTimeoutRef.current !== null)
                window.clearTimeout(codecTimeoutRef.current)
              codecTimeoutRef.current = null
              playerCanPlayRef.current = true
              setPlayerStatus('ready')
              const metadata = localMetadataRef.current
              const selected = fileRef.current
              const url = objectUrlRef.current
              if (metadata && selected && url)
                void publishPreparedMedia(metadata, selected, url).catch(
                  (cause) => {
                    setError(
                      cause instanceof Error
                        ? cause.message
                        : 'Could not prepare this video.',
                    )
                  },
                )
              if (!isHost) reconcileLocalFile(mediaStateRef.current, true)
            }}
            onWaiting={() => setPlayerStatus('waiting')}
            onStalled={() => setPlayerStatus('stalled')}
            onError={() => {
              if (codecTimeoutRef.current !== null)
                window.clearTimeout(codecTimeoutRef.current)
              codecTimeoutRef.current = null
              setPlayerStatus('error')
              setLocalStatus('unsupported')
              localStatusRef.current = 'unsupported'
              setError(
                'This video’s codec could not be decoded by the browser. Try an H.264 MP4 or another MP4/WebM file.',
              )
              const media = mediaStateRef.current?.media
              if (media)
                void setMediaReadiness(socket, {
                  roomId,
                  mediaId: media.mediaId,
                  status: 'unsupported',
                })
            }}
            onTimeUpdate={(event) =>
              setCurrentTime(event.currentTarget.currentTime)
            }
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
            <span className="film-mark">
              <Film size={27} />
            </span>
            <strong>
              {currentMedia
                ? 'Your copy is waiting'
                : 'The room is ready when you are'}
            </strong>
            <span>
              {currentMedia
                ? 'Select the same video file as the host.'
                : 'The host can choose a local MP4 or WebM video.'}
            </span>
            <button
              className="button"
              onClick={() => inputRef.current?.click()}
            >
              <Upload size={15} />
              {isHost ? 'Choose a video' : 'Choose your copy'}
            </button>
          </div>
        )}
        {objectUrl &&
          (playerStatus === 'loading' ||
            playerStatus === 'waiting' ||
            playerStatus === 'stalled') && (
            <div className="player-status" role="status">
              {playerStatus === 'loading'
                ? 'Loading video…'
                : playerStatus === 'stalled'
                  ? 'Video is stalled while buffering…'
                  : 'Buffering…'}
            </div>
          )}
        <input
          ref={inputRef}
          className="visually-hidden"
          type="file"
          accept="video/mp4,video/webm,.mp4,.webm"
          aria-label={
            isHost ? 'Choose or replace local video' : 'Choose your local copy'
          }
          onChange={(event) => {
            chooseFile(event.target.files?.[0])
            event.currentTarget.value = ''
          }}
        />
      </div>

      <div className="player-controls">
        <div className="player-buttons">
          {isHost ? (
            <button
              className="player-icon-button"
              disabled={!readyToControl}
              onClick={togglePlayback}
              aria-label={
                playback?.isPlaying
                  ? 'Pause video for everyone'
                  : 'Play video for everyone'
              }
            >
              {playback?.isPlaying ? <Pause size={17} /> : <Play size={17} />}
            </button>
          ) : (
            <span className="viewer-control-note">
              Playback is controlled by the host
            </span>
          )}
          <span className="time-readout">
            {formatTime(currentTime)} <i>/</i> {formatTime(duration)}
          </span>
        </div>
        <input
          className="seek-slider"
          type="range"
          min={0}
          max={Math.max(1, duration)}
          step={0.1}
          value={Math.min(currentTime, duration || 0)}
          disabled={!readyToControl || !duration}
          aria-label="Seek video for everyone"
          onChange={(event) => {
            const value = Number(event.currentTarget.value)
            setCurrentTime(value)
            if (videoRef.current) videoRef.current.currentTime = value
          }}
          onPointerUp={(event) =>
            void sendPlaybackCommand('seek', Number(event.currentTarget.value))
          }
          onKeyUp={(event) =>
            void sendPlaybackCommand('seek', Number(event.currentTarget.value))
          }
        />
        <button
          className="button replace-button"
          onClick={() => inputRef.current?.click()}
        >
          {isHost
            ? currentMedia
              ? 'Replace video'
              : 'Choose video'
            : 'Choose my file'}
        </button>
      </div>

      <SubtitleControls
        roomId={roomId}
        userId={userId}
        mediaId={currentMedia?.mediaId ?? null}
        isHost={isHost}
        socket={socket}
        videoRef={videoRef}
        onError={setError}
        onStatus={onSubtitleStatus}
        onTrack={onSubtitleTrack}
        onRoomState={onSubtitleRoomState}
      />

      {autoplayBlocked && (
        <div className="playback-notice" role="status">
          <span>Your browser needs a tap before it can start this video.</span>
          <button className="button" onClick={enablePlayback}>
            Enable playback
          </button>
        </div>
      )}
      {error && (
        <p
          className={error.includes('copied') ? 'success' : 'error watch-error'}
          role={error.includes('copied') ? 'status' : 'alert'}
        >
          {error}
        </p>
      )}

      <div className="watch-lower-row">
        <div className="watch-participants">
          <h3>
            In this room{' '}
            <small>
              {room.participants.length}/{room.maxParticipants}
            </small>
          </h3>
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
                    {participant.username.slice(0, 1).toUpperCase()}
                  </span>
                  <span>
                    {participant.username}
                    <small>
                      {participant.online ? 'Online' : 'Reconnecting'} · Video{' '}
                      {mediaStatusText(readiness)} · Subtitles{' '}
                      {subtitleReadiness}
                    </small>
                  </span>
                  {participant.isHost && <b className="host-badge">HOST</b>}
                  {readiness === 'ready' && (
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
                        ? 'Select the host’s video from your device.'
                        : 'Waiting for the host to select a video.'}{' '}
              · Subtitles {subtitleStatus}
            </small>
          </div>
          <span className="ready-file-name">{file?.name ?? ''}</span>
        </div>
      </div>
      {dragging && (
        <div className="drop-hint">Drop your video to select it</div>
      )}
      {remoteApplyRef.current && (
        <span className="visually-hidden">Applying room playback state</span>
      )}
    </section>
  )
}
