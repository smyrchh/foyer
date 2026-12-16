import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type SyntheticEvent,
} from 'react'
import {
  Check,
  Activity,
  Film,
  Upload,
  Maximize,
  PictureInPicture2,
  PanelsTopLeft,
} from 'lucide-react'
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
import type { LocalSource } from './engine/prepare'
import Tracks from './engine/Tracks'
import {
  MediaTimeline,
  MediaPlayerShell,
  SyncIndicator,
  TransportControls,
  VolumeControl,
} from '../../components/media/Controls'
import { createFileMetadata, mediaMatches, supportedVideoMime } from './media'
import {
  decoderCorrection,
  estimateServerOffset,
  expectedPosition,
  snapshotDisposition,
} from './synchronization'
import { decoderStatus, tracePlayback, type PlayerStatus } from './decoder'
import SubtitleControls, { type CaptionActions } from './SubtitleControls'
import Commands, {type Action} from '../../components/ui/Commands'
import SyncInsights from './SyncInsights'
import { useManualSync } from './useManualSync'
import AmbientVideoGlow from './AmbientVideoGlow'

type Props = {
  roomId: string
  userId: string
  room: RoomSnapshot
  socket: RoomSocket
  active?: boolean
  roomActions?: Action[]
  onFocusModeChange?: (active: boolean) => void
}

type LocalStatus = 'waiting' | 'checking' | 'ready' | 'mismatch' | 'unsupported'
type Command = {action:'play'|'pause'|'seek'; positionSeconds:number}
type PendingCommands = { mediaId:string; current:Command; queue:Command[] }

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
  active = true,
  roomActions = [],
  onFocusModeChange,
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
  const shell = useRef<HTMLDivElement>(null)
  const [cinema, setCinema] = useState(false)
  const [ambient, setAmbient] = useState(
    () => localStorage.getItem('afterhours.video.ambient') !== 'off',
  )
  const [awake, setAwake] = useState(true)
  const hideTimer = useRef<number>()
  const stage = useRef<HTMLDialogElement>(null)
  const captions = useRef<CaptionActions>(null)
  const [insights, setInsights] = useState(false)
  const [full, setFull] = useState(false)
  const [lastSync, setLastSync] = useState<number | null>(null)
  const manual = useManualSync(socket, roomId)
  const { accepted: acceptManual, sendSnapshot } = manual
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
  function toggleAmbient() {
    const next = !ambient
    setAmbient(next)
    try {
      localStorage.setItem('afterhours.video.ambient', next ? 'on' : 'off')
    } catch {
      /* Optional local preference. */
    }
  }
  function wake() {
    setAwake(true)
    window.clearTimeout(hideTimer.current)
    hideTimer.current = window.setTimeout(() => setAwake(false), 2800)
  }
  useEffect(() => () => window.clearTimeout(hideTimer.current), [])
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
  const inputRef = useRef<HTMLInputElement>(null)
  const fileRef = useRef<File | null>(null)
  const objectUrlRef = useRef<string | null>(null)
  const localMetadataRef = useRef<LocalMediaMetadata | null>(null)
  const localStatusRef = useRef<LocalStatus>('waiting')
  const mediaStateRef = useRef<MediaState | null>(null)
  const playbackRef = useRef<PlaybackState | null>(null)
  const clockOffsetRef = useRef(0)
  const retiredSessions = useRef(new Set<string | undefined>())
  const editingTimeline = useRef(false)
  const pending = useRef<PendingCommands | null>(null)
  const hydrated = useRef(false)
  const lastSyncSent = useRef(-Infinity)
  const playRequest = useRef<Promise<void> | null>(null)
  const blocked = useRef(false)
  const [playFailure, setPlayFailure] = useState('')
  const deferred = useRef(false)
  const invalidatePlay = useCallback(() => {
    playRequest.current = null
    blocked.current = false
    setAutoplayBlocked(false)
    setPlayFailure('')
  }, [])
  const startPlaying = useCallback((video: HTMLVideoElement) => {
    if (playRequest.current || blocked.current || !video.paused) return
    const request = video.play()
    playRequest.current = request
    void request.then(() => {
      if(playRequest.current !== request) return
      playRequest.current = null
      setAutoplayBlocked(false)
    }, (cause:unknown)=>{
      if(playRequest.current !== request || videoRef.current !== video) return
      playRequest.current = null
      const name = cause instanceof DOMException ? cause.name : 'PlaybackError'
      tracePlayback(name, 'play-promise', video, playbackRef.current, socket.connected)
      // A source change, seek or pause can interrupt play. The next ready
      // event or sync retries only if the room still wants playback.
      if (name === 'AbortError') return
      blocked.current = true
      if(name === 'NotAllowedError') setAutoplayBlocked(true)
      else setPlayFailure('Playback failed on this device. Retry or choose another copy.')
    })
  },[socket])
  const lastApplied = useRef<{ source: string; state: PlaybackState } | null>(
    null,
  )
  const seekStarted = useRef<number | null>(null)
  const seekCostSeconds = useRef(0)

  const lastReportedRef = useRef('')
  const playerCanPlayRef = useRef(false)
  const preparedSelectionRef = useRef<string | null>(null)
  const preparingSelectionRef = useRef<string | null>(null)
  const codecTimeoutRef = useRef<number | null>(null)

  useEffect(() => () => {
    if (objectUrl) URL.revokeObjectURL(objectUrl)
  }, [objectUrl])
  useEffect(
    () => () => {
      if (codecTimeoutRef.current !== null)
        window.clearTimeout(codecTimeoutRef.current)
    },
    [],
  )

  const sampleDecoder = useCallback((video:HTMLVideoElement) => {
    const status = decoderStatus(video, playerCanPlayRef.current)
    setPlayerStatus(status)
    return status
  }, [])

  const reconcilePlayback = useCallback((next: PlaybackState, origin='local') => {
    const video = videoRef.current
    const media = mediaStateRef.current?.media
    if (!video || !media || !socket.connected || !hydrated.current ||
        video.src !== objectUrlRef.current || next.mediaId !== media.mediaId ||
        localStatusRef.current !== 'ready' || editingTimeline.current || pending.current) return

      const previous = lastApplied.current
      const sameRevision =
        previous?.source === video.src &&
        previous.state.serverSessionId === next.serverSessionId &&
        previous.state.mediaId === next.mediaId &&
        previous.state.revision === next.revision
      const end = Math.min(
        media.durationSeconds,
        Number.isFinite(video.duration)
          ? video.duration
          : media.durationSeconds,
      )
      const expected = Math.min(
        end,
        expectedPosition(next, Date.now() + clockOffsetRef.current),
      )
      tracePlayback(
        'reconcile',
        origin,
        video,
        next,
        socket.connected,
        expected,
      )
      // Pause is safe even during a seek. Position and play must wait for data.
      if (!next.isPlaying || expected >= end) {
        invalidatePlay()
        if (!video.paused) video.pause()
      }
      const status = sampleDecoder(video)
      if (status === 'error') return
      // A new target may replace an unfinished seek once metadata exists.
      // An unchanged snapshot, checkpoint or duplicate ACK cannot.
      const supersedesSeek =
        status === 'seeking' &&
        video.readyState >= 1 &&
        previous?.source === video.src &&
        previous.state.mediaId === next.mediaId &&
        !sameRevision &&
        Math.abs(
          next.positionSeconds -
            expectedPosition(previous.state, next.updatedAt),
        ) > 0.25
      if (
        !supersedesSeek &&
        (status === 'seeking' || status === 'waiting' || status === 'loading')
      ) {
        deferred.current = true
        return
      }
      if (seekStarted.current !== null) {
        seekCostSeconds.current =
          (performance.now() - seekStarted.current) / 1000
        seekStarted.current = null
      }
      deferred.current = false
      lastApplied.current = { source: video.src, state: next }
      const correction = decoderCorrection(
        video.currentTime,
        expected,
        sameRevision && next.isPlaying ? seekCostSeconds.current : 0,
      )
      if (correction.kind === 'none') seekCostSeconds.current = 0
      if (
        supersedesSeek ||
        correction.kind === 'seek' ||
        (!next.isPlaying && correction.kind === 'rate')
      ) {
        seekStarted.current = performance.now()
        video.currentTime = expected
        deferred.current = true
        sampleDecoder(video)
        return
      }
      const rate = next.isPlaying ? correction.playbackRate : 1
      if (video.playbackRate !== rate) video.playbackRate = rate
      if (next.isPlaying && expected < end && !video.ended) startPlaying(video)
    },
    [invalidatePlay, sampleDecoder, socket, startPlaying],
  )

  const applyRemotePlayback = useCallback(
    (next: PlaybackState, periodic = false) => {
      if (
        next.roomId !== roomId ||
        retiredSessions.current.has(next.serverSessionId)
      )
        return false
      const current = playbackRef.current
      const disposition = snapshotDisposition(current, next)
      if (disposition === 'ignore') return false
      if (disposition === 'restart') {
        pending.current = null
        retiredSessions.current.add(current?.serverSessionId)
        // Keep the locally processed file when the durable media identity survives.
        lastReportedRef.current = ''
        if (next.mediaId !== current?.mediaId) {
          videoRef.current?.pause()
          setError(
            'The room server restarted with different media. Choose the current local file.',
          )
        }
      }
      if (disposition !== 'reconcile') {
        playbackRef.current = next
        setPlayback(next)
      }
      if (periodic || disposition !== 'reconcile')
        reconcilePlayback(playbackRef.current!, periodic ? 'playback:sync-response' : 'playback:state')
      return true
    },
    [roomId, reconcilePlayback],
  )

  const applyCurrentPlayback = useCallback(() => {
    if (playbackRef.current) reconcilePlayback(playbackRef.current)
  }, [reconcilePlayback])

  const reconcileLocalFile = useCallback(
    (state: MediaState | null) => {
      const media = state?.media
      if (!media || !socket.connected || !hydrated.current) return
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
      if (lastReportedRef.current === reportKey) return
      lastReportedRef.current = reportKey
      void setMediaReadiness(socket, {
        roomId,
        mediaId: media.mediaId,
        status,
      }).then((result) => {
        if (lastReportedRef.current !== reportKey || !socket.connected ||
            mediaStateRef.current?.media?.mediaId !== media.mediaId) return
        if (!result.ok) {
          lastReportedRef.current = ''
          setError(result.error.message)
        } else if (status === 'ready') applyCurrentPlayback()
      })
    },
    [applyCurrentPlayback, roomId, socket],
  )

  useEffect(() => {
    const onMediaState = (next: MediaState) => {
      if (next.roomId !== roomId || retiredSessions.current.has(next.serverSessionId)) return
      const canonical = playbackRef.current
      if (canonical && next.serverSessionId === canonical.serverSessionId &&
        next.playbackRevision !== undefined && (next.playbackRevision < canonical.revision ||
        (next.playbackRevision === canonical.revision && next.media?.mediaId !== canonical.mediaId))) return
      const oldMediaId = mediaStateRef.current?.media?.mediaId
      if (oldMediaId && next.media?.mediaId !== oldMediaId) {
        pending.current = null
        editingTimeline.current = false
        invalidatePlay()
        videoRef.current?.pause()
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
      if (
        retiredSessions.current.has(response.playback.serverSessionId) ||
        snapshotDisposition(playbackRef.current, response.playback) === 'ignore'
      )
        return
      if (response.clientSentAt < lastSyncSent.current ||
          response.playback.mediaId !== (response.mediaState.media?.mediaId ?? null)) return
      lastSyncSent.current = response.clientSentAt
      hydrated.current = true
      const receivedAt = Date.now()
      setLastSync(receivedAt)
      acceptManual(response.clientSentAt)
      clockOffsetRef.current = estimateServerOffset(
        response.clientSentAt,
        response.serverTime,
        receivedAt,
        response.serverReceivedAt,
      )
      onMediaState(response.mediaState)
      applyRemotePlayback(response.playback, true)
      reconcileLocalFile(response.mediaState)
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
      if (snapshot.roomId === roomId) sendSnapshot()
    }
    const onDisconnect = () => {
      hydrated.current = false
      setLastSync(null)
      lastSyncSent.current = -Infinity
      invalidatePlay()
      editingTimeline.current = false
      pending.current = null
      lastApplied.current = null
      videoRef.current?.pause()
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

    const sync = () => socket.connected && sendSnapshot()
    sync()
    const interval = window.setInterval(sync, 5000)
    const onVisibility = () => {
      if (document.visibilityState === 'visible') sync()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      pending.current = null
      playRequest.current = null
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
  }, [
    sendSnapshot,
    acceptManual,
    applyRemotePlayback,
    invalidatePlay,
    reconcileLocalFile,
    roomId,
    socket,
  ])

  useEffect(() => {
    if (isHost || !mediaState?.media) return
    reconcileLocalFile(mediaState)
  }, [isHost, localMetadata, localStatus, mediaState, reconcileLocalFile])

  const processing = useRef<AbortController | null>(null)
  const failedUrl = useRef<string | null>(null)
  const sourceRef = useRef<LocalSource | null>(null)
  const [bufferedTo, setBufferedTo] = useState(0)
  const [source, setSource] = useState<LocalSource | null>(null)
  useLayoutEffect(() => {
    if (source && videoRef.current) source.attach?.(videoRef.current)
  }, [source])
  const [processingMessage, setProcessingMessage] = useState('')
  useEffect(
    () => () => {
      processing.current?.abort()
      sourceRef.current?.dispose()
    },
    [],
  )

  const [nativeMkv, setNativeMkv] = useState(false)
  const localRetryUrl = useRef<string | null>(null)
  async function chooseFile(
    selected: File | undefined,
    forceRemux = false,
    audioId?: number,
  ) {
    if (!selected) return
    processing.current?.abort()
    const controller = new AbortController()
    processing.current = controller
    setProcessingMessage('')
    const mime = supportedVideoMime(selected)
    // The video element is mounted only after the object URL is set below, so
    // its ref is expected to be null on the first file selection. Let the
    // mounted element's metadata/canplay/error events determine codec support.
    if (!mime) {
      if (codecTimeoutRef.current !== null)
        window.clearTimeout(codecTimeoutRef.current)
      sourceRef.current?.dispose()
      sourceRef.current = null
      setSource(null)
      invalidatePlay()
      pending.current = null
      localStatusRef.current = 'unsupported'
      fileRef.current = selected
      setObjectUrl(null)
      objectUrlRef.current = null
      setLocalMetadata(null)
      localMetadataRef.current = null
      setFile(selected)
      setLocalStatus('unsupported')
      setError(
        'Choose an MP4, WebM or MKV file. MKV support depends on its video and audio codecs.',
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
    setError('')
    setProcessingMessage('Inspecting local streams…')
    let prepared: LocalSource | undefined
    const fail = (message: string) => {
      if (!prepared || sourceRef.current !== prepared) return
      failedUrl.current = prepared.url
      prepared.dispose()
      if (codecTimeoutRef.current !== null)
        window.clearTimeout(codecTimeoutRef.current)
      invalidatePlay()
      videoRef.current?.pause()
      playerCanPlayRef.current = false
      setPlayerStatus('error')
      localStatusRef.current = 'unsupported'
      localMetadataRef.current = null
      setLocalMetadata(null)
      setLocalStatus('unsupported')
      setProcessingMessage('')
      setError(message)
      reconcileLocalFile(mediaStateRef.current)
    }
    const retry = forceRemux && fileRef.current === selected
    const keepIdentity =
      retry &&
      (localStatusRef.current === 'ready' ||
        localRetryUrl.current === objectUrlRef.current)
    try {
      const { prepare } = await import('./engine/prepare')
      controller.signal.throwIfAborted()
      prepared = await prepare(
        selected,
        controller.signal,
        (message) => {
          if (!controller.signal.aborted) setProcessingMessage(message)
        },
        fail,
        {
          force: forceRemux,
          audioId,
          position: retry ? (videoRef.current?.currentTime ?? 0) : 0,
        },
      )
      if (controller.signal.aborted) {
        prepared.dispose()
        URL.revokeObjectURL(prepared.url)
        return
      }
    } catch (cause) {
      if (controller.signal.aborted) return
      setProcessingMessage('')
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not inspect local media. Try another copy.',
      )
      if (!objectUrlRef.current || localStatusRef.current !== 'ready') {
        localStatusRef.current = 'unsupported'
        setLocalStatus('unsupported')
        localMetadataRef.current = null
        setLocalMetadata(null)
        reconcileLocalFile(mediaStateRef.current)
      }
      return
    }
    sourceRef.current?.dispose()
    sourceRef.current = prepared
    setSource(prepared)
    setBufferedTo(0)
    setProcessingMessage(prepared.attach ? prepared.mode + ' locally…' : '')
    setNativeMkv(
      mime === 'video/x-matroska' && prepared.mode === 'Direct playback',
    )
    invalidatePlay()
    pending.current = null
    editingTimeline.current = false
    deferred.current = false
    const url = prepared.url
    fileRef.current = selected
    objectUrlRef.current = url
    failedUrl.current = null
    localRetryUrl.current = keepIdentity ? url : null
    setFile(selected)
    setObjectUrl(url)
    setLocalMetadata(null)
    localMetadataRef.current = null
    lastReportedRef.current = ''
    setLocalStatus('checking')
    localStatusRef.current = 'checking'
    setPlayerStatus('loading')
    setCurrentTime(prepared.start)
    setError('')
    setAutoplayBlocked(false)
    playerCanPlayRef.current = false
    preparedSelectionRef.current = null
    preparingSelectionRef.current = null
    if (codecTimeoutRef.current !== null)
      window.clearTimeout(codecTimeoutRef.current)
    codecTimeoutRef.current = window.setTimeout(() => {
      if (objectUrlRef.current !== url || playerCanPlayRef.current) return
      fail(
        'The local decoder could not prepare a frame. Retry or choose a different audio track or browser.',
      )
    }, 15000)
  }

  async function publishPreparedMedia(
    metadata: LocalMediaMetadata,
    selected: File,
    url: string,
  ) {
    if (
      !socket.connected || !hydrated.current || !playerCanPlayRef.current ||
      fileRef.current !== selected ||
      objectUrlRef.current !== url ||
      preparedSelectionRef.current === url ||
      preparingSelectionRef.current === url
    )
      return
    preparingSelectionRef.current = url
    try {
      const currentMedia = mediaStateRef.current?.media
      if (
        isHost &&
        localRetryUrl.current !== url &&
        !(currentMedia && mediaMatches(metadata, currentMedia))
      ) {
        setLocalStatus('checking')
        localStatusRef.current = 'checking'
        const result = await selectMedia(socket, { roomId, media: metadata })
        if (fileRef.current !== selected || objectUrlRef.current !== url || failedUrl.current === url) return
        if (!result.ok) {
          setError(result.error.message)
          return
        }
        if (!socket.connected || !hydrated.current || retiredSessions.current.has(result.value.playback.serverSessionId) ||
            snapshotDisposition(playbackRef.current, result.value.playback)==='ignore') return
        mediaStateRef.current = result.value.mediaState
        setMediaState(result.value.mediaState)
        applyRemotePlayback(result.value.playback)
        const readiness = await setMediaReadiness(socket, {
          roomId,
          mediaId: result.value.mediaState.media!.mediaId,
          status: 'ready',
        })
        if (fileRef.current !== selected || objectUrlRef.current !== url || failedUrl.current === url) return
        if (!readiness.ok) {
          setError(readiness.error.message)
          return
        }
        if (!socket.connected || !hydrated.current || mediaStateRef.current?.media?.mediaId !== readiness.value.media?.mediaId) return
        lastReportedRef.current = readiness.value.media!.mediaId+':ready'
        setLocalStatus('ready')
        localStatusRef.current = 'ready'
        preparedSelectionRef.current = url
        applyCurrentPlayback()
      } else {
        preparedSelectionRef.current = url
        reconcileLocalFile(mediaStateRef.current)
      }
    } finally {
      if (preparingSelectionRef.current === url)
        preparingSelectionRef.current = null
    }
  }

  // A host can finish reading a local file before the first recovery
  // snapshot. Only decide whether this replaces the room film after hydration.
  useEffect(() => {
    if (isHost && localMetadata && file && objectUrl && mediaState &&
        !preparedSelectionRef.current && playerCanPlayRef.current)
      void publishPreparedMedia(localMetadata, file, objectUrl)
  }, [isHost, localMetadata, file, objectUrl, mediaState])

  async function onMetadataLoaded(event: SyntheticEvent<HTMLVideoElement>) {
    const video = event.currentTarget
    const selected = fileRef.current
    const url = objectUrlRef.current
    if (!selected || !url || video.src !== url || failedUrl.current === url)
      return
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
      const activeSource = sourceRef.current
      if (activeSource?.start && activeSource.url === url)
        video.currentTime = activeSource.start
      const metadata = await createFileMetadata(
        selected,
        activeSource?.info.duration ?? video.duration,
        mime,
      )
      if (
        fileRef.current !== selected ||
        objectUrlRef.current !== url ||
        failedUrl.current === url
      )
        return
      localMetadataRef.current = metadata
      setLocalMetadata(metadata)
      if (playerCanPlayRef.current)
        await publishPreparedMedia(metadata, selected, url)
    } catch (cause) {
      if (
        fileRef.current !== selected ||
        objectUrlRef.current !== url ||
        failedUrl.current === url
      )
        return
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

  async function sendPlaybackCommand(action: Command['action'], positionSeconds: number) {
    const mediaId = mediaStateRef.current?.media?.mediaId
    const canonical = playbackRef.current
    if (!isHost || !mediaId || !canonical || !socket.connected || !hydrated.current ||
        localStatusRef.current !== 'ready' || canonical.mediaId !== mediaId) return
    const command = { action, positionSeconds }
    const active = pending.current
    if(active && active.mediaId===mediaId) {
      // Consecutive seeks supersede each other. Preserve play/pause order.
      if(action==='seek' && active.queue.at(-1)?.action==='seek') active.queue.pop()
      active.queue.push(command)
      return
    }
    const batch: PendingCommands = {mediaId, current:command, queue:[]}
    pending.current=batch
    let revision=canonical.revision
    while (pending.current===batch) {
      const result = await new Promise<FeatureAck<PlaybackState>>((resolve) => {
        socket.timeout(8000).emit('playback:command', {
          roomId,mediaId,expectedRevision:revision,serverSessionId:canonical.serverSessionId,
          ...batch.current,
        }, (timeout,response)=> resolve(timeout ? featureFailure('The room server did not respond.') : response))
      })
      if(pending.current!==batch) return
      if(!result.ok) {
        setError(result.error.message)
        if (socket.connected) sendSnapshot()
        break
      }
      if (!applyRemotePlayback(result.value)) break
      revision=result.value.revision
      const next=batch.queue.shift()
      if(!next || playbackRef.current?.revision!==revision) break
      batch.current=next
    }
    pending.current=null
    applyCurrentPlayback()
  }

  function requestedPosition(video:HTMLVideoElement){
    const active=pending.current
    return active ? (active.queue.at(-1) ?? active.current).positionSeconds : video.currentTime
  }

  function togglePlayback() {
    const video = videoRef.current
    if (!video || localStatusRef.current !== 'ready') return
    const active=pending.current
    let playing=playbackRef.current?.isPlaying ?? false
    if(active) for (const command of [active.current,...active.queue]) {
      if(command.action!=='seek') playing=command.action==='play'
    }
    const position=requestedPosition(video)
    // Keep the user gesture for the host. A rejected command reconciles to
    // the last accepted state, and a pending command fences older snapshots.
    if (!playing && !active && !video.seeking && video.readyState>=2) startPlaying(video)
    void sendPlaybackCommand(playing?'pause':'play', !playing && position>=duration ? 0 : position)
  }

  function enablePlayback() {
    invalidatePlay()
    applyCurrentPlayback()
  }

  function onDecoderEvent(event:SyntheticEvent<HTMLVideoElement>) {
    const video=event.currentTarget
    if(video.src!==objectUrlRef.current || videoRef.current!==video || video.src===failedUrl.current)return
    const status=sampleDecoder(video)
    if (event.type !== 'timeupdate') tracePlayback(event.type,'decoder',video,playbackRef.current,socket.connected)
    if(event.type==='timeupdate'||event.type==='seeked'||event.type==='ended')setCurrentTime(video.currentTime)
    if(event.type==='playing') wake()
    // Only a pending room operation or a playback stall requires immediate
    // reconciliation. A browser-initiated seek gets the ordinary drift check.
    if (status==='waiting'||status==='seeking'||status==='loading'){
      if (status==='waiting' && !video.paused) deferred.current=true
      return
    }
    if (status==='error')return
    if (!playerCanPlayRef.current && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      if (codecTimeoutRef.current !== null) window.clearTimeout(codecTimeoutRef.current)
      codecTimeoutRef.current=null
      playerCanPlayRef.current=true
      setProcessingMessage('')
      const metadata=localMetadataRef.current
      const selected=fileRef.current
      if(metadata && selected) void publishPreparedMedia(metadata,selected,video.src)
      if(!isHost)reconcileLocalFile(mediaStateRef.current)
    }
    if (deferred.current && !video.ended && event.type !== 'timeupdate') applyCurrentPlayback()
  }

  const currentMedia = mediaState?.media ?? null
  const localIsReady =
    localStatus === 'ready' && !!currentMedia && localMetadata !== null
  const readyToControl = isHost && localIsReady && socket.connected
  const duration =
    localMetadata?.durationSeconds ?? currentMedia?.durationSeconds ?? 0

  const statusText = !socket.connected
    ? 'Reconnecting…'
    : localIsReady
      ? autoplayBlocked
        ? 'Tap to enable playback'
        : playerStatus === 'waiting' || playerStatus === 'seeking'
          ? 'Buffering locally'
          : playFailure
            ? 'Playback failed'
            : playerStatus === 'ended'
              ? 'Playback ended'
              : playback?.isPlaying && playerStatus === 'playing'
                ? 'Following room playback'
                : playback?.isPlaying
                  ? 'Starting playback…'
                  : 'Room paused'
      : mediaStatusText(localStatus)
  useEffect(() => {
    if (!manual.awaitingDecoder) return
    const video = videoRef.current
    if (
      !video ||
      !localIsReady ||
      !playback ||
      autoplayBlocked ||
      playFailure
    ) {
      manual.finish(
        'Playback unavailable. Check local media and playback permissions.',
      )
      return
    }
    if (
      pending.current ||
      editingTimeline.current ||
      video.seeking ||
      video.readyState < 2 ||
      playerStatus === 'waiting'
    )
      return
    const target = Math.min(
      duration,
      expectedPosition(playback, Date.now() + clockOffsetRef.current),
    )
    if (
      Math.abs(video.currentTime - target) <= 0.25 &&
      video.paused === (!playback.isPlaying || target >= duration)
    )
      manual.finish('Playback synchronized.')
  }, [
    manual.awaitingDecoder,
    manual.finish,
    localIsReady,
    playback,
    autoplayBlocked,
    playFailure,
    currentTime,
    playerStatus,
    duration,
    lastSync,
  ])

  const actions: Action[] = []
  if (readyToControl) {
    actions.push({
      group: 'Playback',
      label: playback?.isPlaying ? 'Pause' : 'Play',
      key: ' ',
      run: togglePlayback,
    })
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
          <p className="eyebrow">THE WATCH ROOM</p>
          <h2>
            {currentMedia ? currentMedia.filename : 'Choose a film to begin'}
          </h2>
          <p className="watch-subtitle">
            {currentMedia
              ? `${currentMedia.mimeType === 'video/x-matroska' ? 'MKV' : currentMedia.mimeType.replace('video/', '').toUpperCase()} · ${formatTime(currentMedia.durationSeconds)}`
              : 'Each person chooses their own local copy. Video files stay on your devices.'}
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
            className={`film-shell ${cinema ? 'cinema' : ''} ${!awake && playerStatus === 'playing' ? 'controls-asleep' : ''}`}
            onPointerMove={wake}
            onPointerDown={wake}
            onFocus={wake}
            onKeyDown={wake}
          >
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
                  preload="auto"
                  onLoadedMetadata={(event) => void onMetadataLoaded(event)}
                  onLoadStart={() => {
                    seekCostSeconds.current = 0
                    seekStarted.current = null
                    setPlayerStatus('loading')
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
                  onProgress={event => {
                    const ranges = event.currentTarget.buffered
                    if (source?.attach && ranges.length)
                      setBufferedTo(Math.floor(ranges.end(ranges.length - 1)))
                  }}
                  onEnded={(event) => {
                    onDecoderEvent(event)
                    if (
                      event.currentTarget.ended &&
                      isHost &&
                      !pending.current &&
                      playbackRef.current?.isPlaying
                    )
                      void sendPlaybackCommand('pause', duration)
                  }}
                  onError={(event) => {
                    if (event.currentTarget.src !== objectUrlRef.current) return
                    failedUrl.current = event.currentTarget.src
                    sourceRef.current?.dispose()
                    setProcessingMessage('')
                    invalidatePlay()
                    playerCanPlayRef.current = false
                    localMetadataRef.current = null
                    setLocalMetadata(null)
                    if (codecTimeoutRef.current !== null)
                      window.clearTimeout(codecTimeoutRef.current)
                    codecTimeoutRef.current = null
                    setPlayerStatus('error')
                    setLocalStatus('unsupported')
                    localStatusRef.current = 'unsupported'
                    setError(
                      source?.attach ? 'The browser rejected the prepared stream. Retry or choose another audio track.' :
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
                      ? 'Select the matching local video again. Files stay on your device.'
                      : 'Choose a local MP4, WebM or compatible MKV.'}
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
                type="file"
                accept="video/mp4,video/webm,video/x-matroska,.mp4,.webm,.mkv"
                aria-label={
                  isHost
                    ? 'Choose or replace local video'
                    : 'Choose your local copy'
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
                  <TransportControls
                    playing={!!playback?.isPlaying}
                    disabled={!readyToControl}
                    onToggle={togglePlayback}
                  />
                ) : (
                  <span className="viewer-control-note">
                    Playback is controlled by the host
                  </span>
                )}
              </div>
              <MediaTimeline
                position={currentTime}
                duration={duration}
                disabled={!readyToControl}
                onSeekStart={() => {
                  editingTimeline.current = true
                }}
                onSeekCancel={() => {
                  editingTimeline.current = false
                  applyCurrentPlayback()
                }}
                onSeek={(n) => {
                  editingTimeline.current = false
                  void sendPlaybackCommand('seek', n)
                }}
              />
              <VolumeControl
                key={objectUrl}
                element={videoRef}
                disabled={!objectUrl}
              />
              <div className="screen-controls">
                <button
                  type="button"
                  aria-label="Ambient light"
                  title="Ambient light"
                  aria-pressed={ambient}
                  onClick={toggleAmbient}
                >
                  ◌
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
                {document.pictureInPictureEnabled && (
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
            {insights && (
              <SyncInsights
                close={() => setInsights(false)}
                video={videoRef}
                playback={playback}
                offset={clockOffsetRef.current}
                lastSync={lastSync}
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
              {processingMessage && (
                <div role="status">
                  {processingMessage}
                  <button
                    onClick={() => {
                      processing.current?.abort()
                      if (sourceRef.current?.attach && !playerCanPlayRef.current) {
                        sourceRef.current.dispose()
                        sourceRef.current = null
                        setSource(null)
                        setFile(null)
                        fileRef.current = null
                        setObjectUrl(null)
                        objectUrlRef.current = null
                        localMetadataRef.current = null
                        setLocalMetadata(null)
                        localStatusRef.current = 'waiting'
                        setLocalStatus('waiting')
                        if (codecTimeoutRef.current !== null) window.clearTimeout(codecTimeoutRef.current)
                      }
                      setProcessingMessage('')
                      setError('Local processing cancelled. Choose a file to try again.')
                    }}
                  >
                    Cancel processing
                  </button>
                </div>
              )}
              {source && file && playerStatus === 'error' && !processingMessage && !nativeMkv && (
                <button className="button" onClick={() => chooseFile(file, true, source.audioId)}>Retry local playback</button>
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
                    onClick={() => chooseFile(file, true)}
                  >
                    Remux MKV locally
                  </button>
                )}
              {(playerStatus === 'seeking' || playerStatus === 'waiting') &&
                localIsReady && (
                  <button
                    className="button"
                    onClick={() => {
                      const video = videoRef.current
                      if (!video) return
                      invalidatePlay()
                      deferred.current = true
                      lastApplied.current = null
                      if (source?.attach && file) void chooseFile(file, true, source.audioId)
                      else {
                        playerCanPlayRef.current = false
                        video.load()
                      }
                    }}
                  >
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
          onClick={() => setInsights(true)}
        >
          <SyncIndicator>{statusText}</SyncIndicator>
        </button>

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

      {source && file && <Tracks source={source} bufferedTo={bufferedTo ? formatTime(bufferedTo) : undefined} busy={!!processingMessage} onSelect={id => void chooseFile(file, true, id)} />}
      <details className="caption-settings">
        <summary>
          <span>Subtitles &amp; appearance</span>
          {subtitleState?.subtitle && !subtitleTrack && (
            <small> · Select your local subtitle file</small>
          )}
        </summary>
        <SubtitleControls
          embedded={localIsReady && file && source ? {file, tracks:source.info.captions} : undefined}
          controls={captions}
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
      </details>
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
    </MediaPlayerShell>
  )
}
