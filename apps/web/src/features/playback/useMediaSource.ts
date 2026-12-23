import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject,
  type SyntheticEvent,
} from 'react'
import type {
  FeatureAck,
  LocalMediaMetadata,
  MediaParticipantStatus,
  MediaState,
  PlaybackState,
} from '@foyer/contracts'
import type { RoomSocket } from '../../lib/room-socket'
import type { Task } from '../transfers/task'
import type { PlayerStatus } from './decoder'
import type { LocalSource } from './engine/prepare'
import { createFileMetadata, mediaMatches, supportedVideoMime } from './media'
import type { LocalStatus } from './readiness'
import { expectedPosition, snapshotDisposition } from './synchronization'
import { featureFailure, type MediaSyncBridge } from './usePlaybackSync'

function selectMedia(
  socket: RoomSocket,
  input: {
    roomId: string
    media: LocalMediaMetadata
    expectedMediaId: string | null
  },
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
    status: MediaParticipantStatus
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

type UseMediaSourceOptions = {
  roomId: string
  userId: string
  socket: RoomSocket
  maySelect: boolean
  videoRef: RefObject<HTMLVideoElement | null>
  mediaState: MediaState | null
  mediaStateRef: MutableRefObject<MediaState | null>
  playbackRef: MutableRefObject<PlaybackState | null>
  hydratedRef: MutableRefObject<boolean>
  clockOffsetRef: MutableRefObject<number>
  retiredSessionsRef: MutableRefObject<Set<string | undefined>>
  removalRef: MutableRefObject<string | null>
  mediaBridgeRef: MutableRefObject<MediaSyncBridge | null>
  invalidatePlay: () => void
  resetPlaybackRefs: () => void
  applyCurrentPlayback: () => void
  acceptSelectedMedia: (mediaState: MediaState, playback: PlaybackState) => void
  sendSnapshot: () => void
  finishSync: (message: string) => void
  markSeekDeferred: () => void
  setPlayerStatus: (status: PlayerStatus) => void
  setCurrentTime: (seconds: number) => void
  setError: (message: string) => void
  setDragging: (dragging: boolean) => void
  onResetSubtitles: () => void
  onResetUiOnRelease: () => void
}

/**
 * Manages local video file selection, inspection, MKV/MSE remuxing, progressive
 * streaming, MediaSource/Blob lifecycle, readiness reporting, and cleanup.
 */
export function useMediaSource({
  roomId,
  userId,
  socket,
  maySelect,
  videoRef,
  mediaState,
  mediaStateRef,
  playbackRef,
  hydratedRef,
  clockOffsetRef,
  retiredSessionsRef,
  removalRef,
  mediaBridgeRef,
  invalidatePlay,
  resetPlaybackRefs,
  applyCurrentPlayback,
  acceptSelectedMedia,
  sendSnapshot,
  finishSync,
  markSeekDeferred,
  setPlayerStatus,
  setCurrentTime,
  setError,
  setDragging,
  onResetSubtitles,
  onResetUiOnRelease,
}: UseMediaSourceOptions) {
  const [file, setFile] = useState<File | null>(null)
  const [objectUrl, setObjectUrl] = useState<string | null>(null)
  const [localMetadata, setLocalMetadata] = useState<LocalMediaMetadata | null>(
    null,
  )
  const [localStatus, setLocalStatus] = useState<LocalStatus>('waiting')
  const [source, setSource] = useState<LocalSource | null>(null)
  const [bufferedTo, setBufferedTo] = useState(0)
  const [processingMessage, setProcessingMessage] = useState('')
  const [nativeMkv, setNativeMkv] = useState(false)
  const [localGeneration, setLocalGeneration] = useState(0)
  const [watching, setWatching] = useState<Task | null>(null)
  const [canPlay, setCanPlay] = useState(false)

  const inputRef = useRef<HTMLInputElement>(null)
  const progressiveRef = useRef<Task | null>(null)
  const fileRef = useRef<File | null>(null)
  const objectUrlRef = useRef<string | null>(null)
  const localMetadataRef = useRef<LocalMediaMetadata | null>(null)
  const localStatusRef = useRef<LocalStatus>('waiting')
  const lastReportedRef = useRef('')
  const playerCanPlayRef = useRef(false)
  const preparedSelectionRef = useRef<string | null>(null)
  const preparingSelectionRef = useRef<string | null>(null)
  const codecTimeoutRef = useRef<number | null>(null)
  const processingRef = useRef<AbortController | null>(null)
  const failedUrlRef = useRef<string | null>(null)
  const sourceRef = useRef<LocalSource | null>(null)
  const localRetryUrlRef = useRef<string | null>(null)

  useEffect(
    () => () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    },
    [objectUrl],
  )

  useEffect(
    () => () => {
      if (codecTimeoutRef.current !== null)
        window.clearTimeout(codecTimeoutRef.current)
    },
    [],
  )

  useLayoutEffect(() => {
    if (source && videoRef.current) source.attach?.(videoRef.current)
  }, [source, videoRef])

  useEffect(
    () => () => {
      processingRef.current?.abort()
      sourceRef.current?.dispose()
    },
    [],
  )

  const reconcileLocalFile = useCallback(
    (state: MediaState | null) => {
      const media = state?.media
      if (!media || !socket.connected || !hydratedRef.current) return
      const local = localMetadataRef.current
      let status: MediaParticipantStatus | null = null
      if (local) {
        status = !playerCanPlayRef.current
          ? 'checking'
          : mediaMatches(local, media)
            ? 'ready'
            : 'mismatch'
      } else if (localStatusRef.current === 'unsupported') {
        status = 'unsupported'
      } else if (
        !fileRef.current &&
        state.participants.some(
          (p) => p.userId === userId && p.status !== 'waiting',
        )
      ) {
        status = 'waiting'
      }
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
        if (
          lastReportedRef.current !== reportKey ||
          !socket.connected ||
          mediaStateRef.current?.media?.mediaId !== media.mediaId
        )
          return
        if (!result.ok) {
          lastReportedRef.current = ''
          setError(result.error.message)
        } else if (status === 'ready') {
          applyCurrentPlayback()
        }
      })
    },
    [
      applyCurrentPlayback,
      hydratedRef,
      mediaStateRef,
      roomId,
      setError,
      socket,
      userId,
    ],
  )

  const releaseLocalVideo = useCallback(() => {
    // Fence async inspection, decoder events and command acknowledgements first.
    progressiveRef.current = null
    setWatching(null)
    objectUrlRef.current = null
    fileRef.current = null
    localMetadataRef.current = null
    playerCanPlayRef.current = false
    setCanPlay(false)
    failedUrlRef.current = localRetryUrlRef.current = null
    preparedSelectionRef.current = preparingSelectionRef.current = null
    resetPlaybackRefs()
    lastReportedRef.current = ''
    localStatusRef.current = 'waiting'
    invalidatePlay()
    finishSync('')
    if (codecTimeoutRef.current !== null)
      window.clearTimeout(codecTimeoutRef.current)
    processingRef.current?.abort()
    processingRef.current = null
    setDragging(false)
    const video = videoRef.current
    video?.pause()
    sourceRef.current?.dispose()
    sourceRef.current = null
    if (video) {
      if (document.pictureInPictureElement === video)
        void document.exitPictureInPicture().catch(() => {})
      for (const track of Array.from(video.textTracks)) track.mode = 'disabled'
      video.removeAttribute('src')
      video.load()
    }
    onResetUiOnRelease()
    setProcessingMessage('')
    setSource(null)
    setNativeMkv(false)
    setFile(null)
    setObjectUrl(null)
    setLocalMetadata(null)
    setCurrentTime(0)
    setBufferedTo(0)
    onResetSubtitles()
    setLocalGeneration((n) => n + 1)
    setPlayerStatus('idle')
    setLocalStatus('waiting')
    setError('')
  }, [
    finishSync,
    invalidatePlay,
    onResetSubtitles,
    onResetUiOnRelease,
    resetPlaybackRefs,
    setCurrentTime,
    setDragging,
    setError,
    setPlayerStatus,
    videoRef,
  ])

  const removeLocal = useCallback(() => {
    releaseLocalVideo()
    const id = mediaStateRef.current?.media?.mediaId
    if (!id || !socket.connected) return
    const key = id + ':waiting'
    lastReportedRef.current = key
    void setMediaReadiness(socket, {
      roomId,
      mediaId: id,
      status: 'waiting',
    }).then((result) => {
      if (!result.ok && lastReportedRef.current === key) {
        lastReportedRef.current = ''
        setError('Local video removed. Retrying the room status update…')
        if (socket.connected) sendSnapshot()
      }
    })
  }, [mediaStateRef, releaseLocalVideo, roomId, sendSnapshot, setError, socket])

  const publishPreparedMedia = useCallback(
    async (metadata: LocalMediaMetadata, selected: File, url: string) => {
      if (
        removalRef.current ||
        !socket.connected ||
        !hydratedRef.current ||
        !playerCanPlayRef.current ||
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
          maySelect &&
          localRetryUrlRef.current !== url &&
          !(currentMedia && mediaMatches(metadata, currentMedia))
        ) {
          setLocalStatus('checking')
          localStatusRef.current = 'checking'
          const result = await selectMedia(socket, {
            roomId,
            media: metadata,
            expectedMediaId: currentMedia?.mediaId ?? null,
          })
          if (
            fileRef.current !== selected ||
            objectUrlRef.current !== url ||
            failedUrlRef.current === url
          )
            return
          if (!result.ok) {
            setError(result.error.message)
            return
          }
          if (
            !socket.connected ||
            !hydratedRef.current ||
            retiredSessionsRef.current.has(
              result.value.playback.serverSessionId,
            ) ||
            snapshotDisposition(playbackRef.current, result.value.playback) ===
              'ignore'
          )
            return
          acceptSelectedMedia(result.value.mediaState, result.value.playback)
          const readiness = await setMediaReadiness(socket, {
            roomId,
            mediaId: result.value.mediaState.media!.mediaId,
            status: 'ready',
          })
          if (
            fileRef.current !== selected ||
            objectUrlRef.current !== url ||
            failedUrlRef.current === url
          )
            return
          if (!readiness.ok) {
            setError(readiness.error.message)
            return
          }
          if (
            !socket.connected ||
            !hydratedRef.current ||
            mediaStateRef.current?.media?.mediaId !==
              readiness.value.media?.mediaId
          )
            return
          lastReportedRef.current = readiness.value.media!.mediaId + ':ready'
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
    },
    [
      acceptSelectedMedia,
      applyCurrentPlayback,
      hydratedRef,
      maySelect,
      mediaStateRef,
      playbackRef,
      reconcileLocalFile,
      removalRef,
      retiredSessionsRef,
      roomId,
      setError,
      socket,
    ],
  )

  useEffect(() => {
    if (!mediaState?.media || (maySelect && !preparedSelectionRef.current))
      return
    reconcileLocalFile(mediaState)
  }, [maySelect, localMetadata, localStatus, mediaState, reconcileLocalFile])

  // A member can finish reading a local file before the first recovery
  // snapshot. Only decide whether this replaces the room film after hydration.
  useEffect(() => {
    if (
      maySelect &&
      localMetadata &&
      file &&
      objectUrl &&
      mediaState &&
      !preparedSelectionRef.current &&
      playerCanPlayRef.current
    )
      void publishPreparedMedia(localMetadata, file, objectUrl)
  }, [
    maySelect,
    localMetadata,
    file,
    objectUrl,
    mediaState,
    publishPreparedMedia,
  ])

  useEffect(() => {
    if (!watching) return
    const timer = setInterval(() => {
      if (
        watching.fatal ||
        watching.status === 'cancelled' ||
        watching.status === 'rejected'
      ) {
        removeLocal()
        setError(watching.error || 'Download stopped.')
      }
    }, 350)
    return () => clearInterval(timer)
  }, [removeLocal, setError, watching])

  const chooseFile = useCallback(
    async (
      selected: File | undefined,
      forceRemux = false,
      audioId?: number,
    ) => {
      if (!selected || removalRef.current) return
      if (progressiveRef.current) releaseLocalVideo()
      processingRef.current?.abort()
      const controller = new AbortController()
      processingRef.current = controller
      setProcessingMessage('')
      const mime = supportedVideoMime(selected)
      // The video element is mounted only after the object URL is set below, so
      // its ref is expected to be null on the first file selection. Let the
      // mounted element's metadata/canplay/error events determine codec support.
      if (!mime) {
        if (playerCanPlayRef.current && localStatusRef.current === 'ready') {
          setError(
            'Unsupported video container. Choose MP4, WebM or MKV to replace the current video.',
          )
          return
        }
        if (codecTimeoutRef.current !== null)
          window.clearTimeout(codecTimeoutRef.current)
        sourceRef.current?.dispose()
        sourceRef.current = null
        setSource(null)
        invalidatePlay()
        resetPlaybackRefs()
        localStatusRef.current = 'unsupported'
        fileRef.current = selected
        setObjectUrl(null)
        objectUrlRef.current = null
        setLocalMetadata(null)
        localMetadataRef.current = null
        setFile(selected)
        setLocalStatus('unsupported')
        setError(
          'Unsupported video container. Choose an MP4, WebM or MKV file with compatible codecs.',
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
        failedUrlRef.current = prepared.url
        prepared.dispose()
        if (codecTimeoutRef.current !== null)
          window.clearTimeout(codecTimeoutRef.current)
        invalidatePlay()
        videoRef.current?.pause()
        playerCanPlayRef.current = false
        setCanPlay(false)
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
          localRetryUrlRef.current === objectUrlRef.current)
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
        if (controller.signal.aborted || removalRef.current) {
          if (!controller.signal.aborted) setProcessingMessage('')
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
      resetPlaybackRefs()
      const url = prepared.url
      fileRef.current = selected
      objectUrlRef.current = url
      failedUrlRef.current = null
      localRetryUrlRef.current = keepIdentity ? url : null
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
      playerCanPlayRef.current = false
      setCanPlay(false)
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
    },
    [
      invalidatePlay,
      mediaStateRef,
      reconcileLocalFile,
      releaseLocalVideo,
      removalRef,
      resetPlaybackRefs,
      roomId,
      setCurrentTime,
      setError,
      setPlayerStatus,
      socket,
      videoRef,
    ],
  )

  const onMetadataLoaded = useCallback(
    async (event: SyntheticEvent<HTMLVideoElement>) => {
      const video = event.currentTarget
      const selected = fileRef.current
      const url = objectUrlRef.current
      if (
        !selected ||
        !url ||
        video.src !== url ||
        failedUrlRef.current === url
      )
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
          failedUrlRef.current === url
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
          failedUrlRef.current === url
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
    },
    [
      mediaStateRef,
      publishPreparedMedia,
      roomId,
      setError,
      setPlayerStatus,
      socket,
    ],
  )

  const startWatching = useCallback(
    async (task: Task) => {
      const currentMedia = mediaStateRef.current?.media
      if (!currentMedia || task.m.file.media?.key !== currentMedia.mediaId)
        return
      releaseLocalVideo()
      const controller = new AbortController()
      processingRef.current = controller
      progressiveRef.current = task
      setWatching(task)
      setProcessingMessage('Checking verified MP4 data…')
      function fail() {
        if (controller.signal.aborted) return
        removeLocal()
        setError(
          'This stream could not be prepared. Finish downloading and open the verified file. Progressive playback requires a fast-start H.264/AAC MP4.',
        )
      }
      try {
        const { progressive } = await import('./engine/progressive')
        const state = playbackRef.current
        const prepared = await progressive(
          task,
          currentMedia,
          state
            ? expectedPosition(state, Date.now() + clockOffsetRef.current)
            : 0,
          controller.signal,
          fail,
        )
        if (controller.signal.aborted) {
          prepared.dispose()
          URL.revokeObjectURL(prepared.url)
          return
        }
        sourceRef.current = prepared
        objectUrlRef.current = prepared.url
        setSource(prepared)
        setObjectUrl(prepared.url)
        setProcessingMessage('Preparing to watch')
      } catch {
        fail()
      }
    },
    [
      clockOffsetRef,
      mediaStateRef,
      playbackRef,
      releaseLocalVideo,
      removeLocal,
      setError,
    ],
  )

  const joinPlayback = useCallback(() => {
    const currentMedia = mediaStateRef.current?.media
    if (
      !currentMedia ||
      !watching ||
      currentMedia.mediaId !== watching.m.file.media?.key
    )
      return
    playerCanPlayRef.current = true
    setCanPlay(true)
    localMetadataRef.current = currentMedia
    setLocalMetadata(currentMedia)
    setProcessingMessage('')
    reconcileLocalFile(mediaStateRef.current)
  }, [mediaStateRef, reconcileLocalFile, watching])

  const onVideoError = useCallback(
    (event: SyntheticEvent<HTMLVideoElement>) => {
      if (event.currentTarget.src !== objectUrlRef.current) return
      if (progressiveRef.current) {
        removeLocal()
        setError(
          'Playback unavailable. Finish downloading and open the verified file.',
        )
        return
      }
      failedUrlRef.current = event.currentTarget.src
      sourceRef.current?.dispose()
      setProcessingMessage('')
      invalidatePlay()
      playerCanPlayRef.current = false
      setCanPlay(false)
      localMetadataRef.current = null
      setLocalMetadata(null)
      if (codecTimeoutRef.current !== null)
        window.clearTimeout(codecTimeoutRef.current)
      codecTimeoutRef.current = null
      setPlayerStatus('error')
      setLocalStatus('unsupported')
      localStatusRef.current = 'unsupported'
      setError(
        source?.attach
          ? 'The browser rejected the prepared stream. Retry or choose another audio track.'
          : event.currentTarget.error?.code === 2
            ? 'The video can no longer be read. Select the local file again.'
            : event.currentTarget.error?.code === 3
              ? 'Video decoding failed. Check for a damaged file or try a browser with the required codec.'
              : 'This browser cannot play the video or audio format. Try an H.264 MP4 with AAC audio.',
      )
      const media = mediaStateRef.current?.media
      if (media)
        void setMediaReadiness(socket, {
          roomId,
          mediaId: media.mediaId,
          status: 'unsupported',
        })
    },
    [
      invalidatePlay,
      mediaStateRef,
      removeLocal,
      roomId,
      setError,
      setPlayerStatus,
      socket,
      source,
    ],
  )

  const onVideoProgress = useCallback(
    (event: SyntheticEvent<HTMLVideoElement>) => {
      const ranges = event.currentTarget.buffered
      if (source?.attach && ranges.length)
        setBufferedTo(Math.floor(ranges.end(ranges.length - 1)))
    },
    [source],
  )

  const cancelProcessing = useCallback(() => {
    processingRef.current?.abort()
    if (!playerCanPlayRef.current) removeLocal()
    setProcessingMessage('')
    setError('Local processing cancelled. Choose a file to try again.')
  }, [removeLocal, setError])

  const reloadLocalVideo = useCallback(() => {
    const video = videoRef.current
    if (!video) return
    invalidatePlay()
    markSeekDeferred()
    if (source?.attach && file) void chooseFile(file, true, source.audioId)
    else {
      playerCanPlayRef.current = false
      setCanPlay(false)
      video.load()
    }
  }, [chooseFile, file, invalidatePlay, markSeekDeferred, source, videoRef])

  const currentMedia = mediaState?.media ?? null
  const localIsReady =
    localStatus === 'ready' && !!currentMedia && localMetadata !== null
  const duration =
    localMetadata?.durationSeconds ?? currentMedia?.durationSeconds ?? 0

  // Register synchronous bridge handlers for usePlaybackSync socket callbacks.
  mediaBridgeRef.current = {
    objectUrlRef,
    localStatusRef,
    playerCanPlayRef,
    localMetadataRef,
    progressiveRef,
    lastReportedRef,
    failedUrlRef,
    duration,
    releaseLocalVideo,
    resetLocalReadinessForNewMedia: () => {
      localStatusRef.current = localMetadataRef.current ? 'checking' : 'waiting'
      setLocalStatus(localStatusRef.current)
      lastReportedRef.current = ''
    },
    reconcileLocalFile,
    handleSocketDisconnect: () => {
      lastReportedRef.current = ''
      if (localMetadataRef.current) {
        localStatusRef.current = 'checking'
        setLocalStatus('checking')
      }
    },
    handleCanPlayReady: (video) => {
      if (codecTimeoutRef.current !== null)
        window.clearTimeout(codecTimeoutRef.current)
      codecTimeoutRef.current = null
      playerCanPlayRef.current = true
      setCanPlay(true)
      setProcessingMessage('')
      const metadata = localMetadataRef.current
      const selected = fileRef.current
      if (metadata && selected)
        void publishPreparedMedia(metadata, selected, video.src)
      if (!maySelect) reconcileLocalFile(mediaStateRef.current)
    },
  }

  return {
    file,
    objectUrl,
    objectUrlRef,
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
    releaseLocalVideo,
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
  }
}
