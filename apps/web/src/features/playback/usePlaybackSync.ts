import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject,
  type SyntheticEvent,
} from 'react'
import type {
  FeatureAck,
  LocalMediaMetadata,
  MediaState,
  PlaybackState,
  PlaybackSyncResponse,
  RoomSnapshot,
} from '@foyer/contracts'
import type { RoomSocket } from '../../lib/room-socket'
import type { Task } from '../transfers/task'
import { decoderStatus, tracePlayback, type PlayerStatus } from './decoder'
import type { LocalStatus } from './readiness'
import {
  decoderCorrection,
  estimateServerOffset,
  expectedPosition,
  networkRoundTrip,
  seekPolicy,
  snapshotDisposition,
} from './synchronization'
import { useManualSync } from './useManualSync'

type Command = { action: 'play' | 'pause' | 'seek'; positionSeconds: number }
type PendingCommands = { mediaId: string; current: Command; queue: Command[] }

export type MediaSyncBridge = {
  objectUrlRef: MutableRefObject<string | null>
  localStatusRef: MutableRefObject<LocalStatus>
  playerCanPlayRef: MutableRefObject<boolean>
  localMetadataRef: MutableRefObject<LocalMediaMetadata | null>
  progressiveRef: MutableRefObject<Task | null>
  lastReportedRef: MutableRefObject<string>
  failedUrlRef: MutableRefObject<string | null>
  duration: number
  releaseLocalVideo: () => void
  resetLocalReadinessForNewMedia: () => void
  reconcileLocalFile: (state: MediaState | null) => void
  handleSocketDisconnect: () => void
  handleCanPlayReady: (video: HTMLVideoElement) => void
}

export function featureFailure<T>(message: string): FeatureAck<T> {
  return { ok: false, error: { code: 'SERVER_UNAVAILABLE', message } }
}

type UsePlaybackSyncOptions = {
  roomId: string
  roomParticipantsCount: number
  socket: RoomSocket
  videoRef: RefObject<HTMLVideoElement | null>
  mayPlay: boolean
  maySeek: boolean
  mayRemove: boolean
  mediaBridgeRef: MutableRefObject<MediaSyncBridge | null>
  onClearSubtitleState: () => void
  onWake: () => void
  onError: (message: string) => void
}

/**
 * Manages canonical room playback state, clock synchronization, drift correction,
 * command queuing, autoplay recovery, buffering/waiting state, and server restart recovery.
 */
export function usePlaybackSync({
  roomId,
  roomParticipantsCount,
  socket,
  videoRef,
  mayPlay,
  maySeek,
  mayRemove,
  mediaBridgeRef,
  onClearSubtitleState,
  onWake,
  onError,
}: UsePlaybackSyncOptions) {
  const [mediaState, setMediaState] = useState<MediaState | null>(null)
  const [playback, setPlayback] = useState<PlaybackState | null>(null)
  const [playerStatus, setPlayerStatus] = useState<PlayerStatus>('idle')
  const [currentTime, setCurrentTime] = useState(0)
  const [autoplayBlocked, setAutoplayBlocked] = useState(false)
  const [playFailure, setPlayFailure] = useState('')
  const [roundTrip, setRoundTrip] = useState<number | null>(null)
  const [lastSync, setLastSync] = useState<number | null>(null)
  const [removing, setRemoving] = useState(false)
  const [confirmId, setConfirmId] = useState<string | null>(null)

  const mediaStateRef = useRef<MediaState | null>(null)
  const playbackRef = useRef<PlaybackState | null>(null)
  const clockOffsetRef = useRef(0)
  const retiredSessionsRef = useRef(new Set<string | undefined>())
  const editingTimelineRef = useRef(false)
  const pendingRef = useRef<PendingCommands | null>(null)
  const hydratedRef = useRef(false)
  const lastSyncSentRef = useRef(-Infinity)
  const playRequestRef = useRef<Promise<void> | null>(null)
  const blockedRef = useRef(false)
  const deferredRef = useRef(false)
  const lastAppliedRef = useRef<{
    source: string
    state: PlaybackState
  } | null>(null)
  const seekStartedRef = useRef<number | null>(null)
  const seekCostSecondsRef = useRef(0)
  const removalRef = useRef<string | null>(null)
  const afterCommandRef = useRef<(() => void) | null>(null)

  const manual = useManualSync(socket, roomId)
  const { accepted: acceptManual, sendSnapshot, finish: finishSync } = manual

  const invalidatePlay = useCallback(() => {
    playRequestRef.current = null
    blockedRef.current = false
    setAutoplayBlocked(false)
    setPlayFailure('')
  }, [])

  const resetPlaybackRefs = useCallback(() => {
    editingTimelineRef.current = false
    deferredRef.current = false
    lastAppliedRef.current = null
    pendingRef.current = null
    seekStartedRef.current = null
    seekCostSecondsRef.current = 0
  }, [])

  const cancelRemoval = useCallback(() => {
    afterCommandRef.current = null
    removalRef.current = null
    setConfirmId(null)
    setRemoving(false)
  }, [])

  const startPlaying = useCallback(
    (video: HTMLVideoElement) => {
      if (playRequestRef.current || blockedRef.current || !video.paused) return
      const request = video.play()
      playRequestRef.current = request
      void request.then(
        () => {
          if (playRequestRef.current !== request) return
          playRequestRef.current = null
          setAutoplayBlocked(false)
        },
        (cause: unknown) => {
          if (playRequestRef.current !== request || videoRef.current !== video)
            return
          playRequestRef.current = null
          const name =
            cause &&
            typeof cause === 'object' &&
            'name' in cause &&
            typeof cause.name === 'string'
              ? cause.name
              : 'PlaybackError'
          tracePlayback(
            name,
            'play-promise',
            video,
            playbackRef.current,
            socket.connected,
          )
          // A source change, seek or pause can interrupt play. The next ready
          // event or sync retries only if the room still wants playback.
          if (name === 'AbortError') return
          blockedRef.current = true
          if (name === 'NotAllowedError') setAutoplayBlocked(true)
          else
            setPlayFailure(
              'Playback failed on this device. Retry or choose another copy.',
            )
        },
      )
    },
    [socket, videoRef],
  )

  const sampleDecoder = useCallback(
    (video: HTMLVideoElement) => {
      const canPlay = mediaBridgeRef.current?.playerCanPlayRef.current ?? false
      const status = decoderStatus(video, canPlay)
      setPlayerStatus(status)
      return status
    },
    [mediaBridgeRef],
  )

  const reconcilePlayback = useCallback(
    (next: PlaybackState, origin = 'local') => {
      const video = videoRef.current
      const media = mediaStateRef.current?.media
      const bridge = mediaBridgeRef.current
      if (
        !video ||
        !media ||
        !bridge ||
        !socket.connected ||
        !hydratedRef.current ||
        video.src !== bridge.objectUrlRef.current ||
        next.mediaId !== media.mediaId ||
        bridge.localStatusRef.current !== 'ready' ||
        editingTimelineRef.current ||
        pendingRef.current
      )
        return

      const previous = lastAppliedRef.current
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
      // Pause immediately. A changed target may need to request different data.
      if (!next.isPlaying || expected >= end) {
        invalidatePlay()
        if (!video.paused) video.pause()
      }
      const status = sampleDecoder(video)
      if (status === 'error') return
      const { sameRevision, supersedesSeek, defer } = seekPolicy(
        previous,
        next,
        video.src,
        status,
        video.readyState,
        origin === 'seek:ack',
      )
      if (defer) {
        deferredRef.current = true
        return
      }
      if (seekStartedRef.current !== null) {
        seekCostSecondsRef.current =
          (performance.now() - seekStartedRef.current) / 1000
        seekStartedRef.current = null
      }
      deferredRef.current = false
      lastAppliedRef.current = { source: video.src, state: next }
      const correction = decoderCorrection(
        video.currentTime,
        expected,
        sameRevision && next.isPlaying ? seekCostSecondsRef.current : 0,
      )
      if (correction.kind === 'none') seekCostSecondsRef.current = 0
      if (
        supersedesSeek ||
        correction.kind === 'seek' ||
        (!next.isPlaying && correction.kind === 'rate')
      ) {
        seekStartedRef.current = performance.now()
        video.currentTime = expected
        deferredRef.current = true
        sampleDecoder(video)
        return
      }
      const rate = next.isPlaying ? correction.playbackRate : 1
      if (video.playbackRate !== rate) video.playbackRate = rate
      if (next.isPlaying && expected < end && !video.ended) startPlaying(video)
    },
    [
      invalidatePlay,
      mediaBridgeRef,
      sampleDecoder,
      socket,
      startPlaying,
      videoRef,
    ],
  )

  const applyRemotePlayback = useCallback(
    (next: PlaybackState, periodic = false) => {
      if (
        next.roomId !== roomId ||
        retiredSessionsRef.current.has(next.serverSessionId)
      )
        return false
      const current = playbackRef.current
      const disposition = snapshotDisposition(current, next)
      if (disposition === 'ignore') return false
      if (disposition === 'restart') {
        pendingRef.current = null
        retiredSessionsRef.current.add(current?.serverSessionId)
        // Keep the locally processed file when the durable media identity survives.
        if (mediaBridgeRef.current)
          mediaBridgeRef.current.lastReportedRef.current = ''
        if (next.mediaId !== current?.mediaId) {
          videoRef.current?.pause()
          onError(
            'The room server restarted with different media. Choose the current local file.',
          )
        }
      }
      if (disposition !== 'reconcile') {
        playbackRef.current = next
        setPlayback(next)
      }
      if (periodic || disposition !== 'reconcile')
        reconcilePlayback(
          playbackRef.current!,
          periodic ? 'playback:sync-response' : 'playback:state',
        )
      return true
    },
    [mediaBridgeRef, onError, reconcilePlayback, roomId, videoRef],
  )

  const applyCurrentPlayback = useCallback(() => {
    if (playbackRef.current) reconcilePlayback(playbackRef.current)
  }, [reconcilePlayback])

  const acceptSelectedMedia = useCallback(
    (nextMediaState: MediaState, nextPlayback: PlaybackState) => {
      mediaStateRef.current = nextMediaState
      setMediaState(nextMediaState)
      applyRemotePlayback(nextPlayback)
    },
    [applyRemotePlayback],
  )

  useEffect(() => {
    const onMediaState = (next: MediaState) => {
      if (
        next.roomId !== roomId ||
        retiredSessionsRef.current.has(next.serverSessionId)
      )
        return
      const canonical = playbackRef.current
      if (
        canonical &&
        next.serverSessionId === canonical.serverSessionId &&
        next.playbackRevision !== undefined &&
        (next.playbackRevision < canonical.revision ||
          (next.playbackRevision === canonical.revision &&
            (next.media?.mediaId ?? null) !== canonical.mediaId))
      )
        return
      const previous = mediaStateRef.current
      if (
        previous &&
        previous.serverSessionId === next.serverSessionId &&
        next.playbackRevision !== undefined &&
        previous.playbackRevision !== undefined &&
        (next.playbackRevision < previous.playbackRevision ||
          (next.playbackRevision === previous.playbackRevision &&
            next.media?.mediaId !== previous.media?.mediaId))
      )
        return
      const oldMediaId = previous?.media?.mediaId
      if (oldMediaId && next.media?.mediaId !== oldMediaId) {
        cancelRemoval()
        onClearSubtitleState()
        const bridge = mediaBridgeRef.current
        if (!next.media || bridge?.progressiveRef.current) {
          bridge?.releaseLocalVideo()
        } else {
          pendingRef.current = null
          editingTimelineRef.current = false
          invalidatePlay()
          videoRef.current?.pause()
          bridge?.resetLocalReadinessForNewMedia()
        }
      }
      mediaStateRef.current = next
      setMediaState(next)
      return true
    }

    const onPlaybackState = (next: PlaybackState) => applyRemotePlayback(next)

    const onSyncResponse = (response: PlaybackSyncResponse) => {
      if (response.roomId !== roomId) return
      if (
        retiredSessionsRef.current.has(response.playback.serverSessionId) ||
        snapshotDisposition(playbackRef.current, response.playback) === 'ignore'
      )
        return
      if (
        response.clientSentAt < lastSyncSentRef.current ||
        response.playback.mediaId !==
          (response.mediaState.media?.mediaId ?? null)
      )
        return
      if (!onMediaState(response.mediaState)) return
      lastSyncSentRef.current = response.clientSentAt
      hydratedRef.current = true
      const receivedAt = Date.now()
      setLastSync(receivedAt)
      setRoundTrip(networkRoundTrip(response, receivedAt))
      acceptManual(response.clientSentAt)
      clockOffsetRef.current = estimateServerOffset(
        response.clientSentAt,
        response.serverTime,
        receivedAt,
        response.serverReceivedAt,
      )
      applyRemotePlayback(response.playback, true)
      mediaBridgeRef.current?.reconcileLocalFile(response.mediaState)
    }

    const onRoomError = (roomError: { code: string; message: string }) => {
      if (
        roomError.code === 'INVALID_SYNC' ||
        roomError.code === 'PLAYBACK_FAILED'
      )
        onError(roomError.message)
    }

    const onRoomJoined = (snapshot: RoomSnapshot) => {
      if (snapshot.roomId === roomId) sendSnapshot()
    }

    const onDisconnect = () => {
      cancelRemoval()
      hydratedRef.current = false
      setLastSync(null)
      setRoundTrip(null)
      lastSyncSentRef.current = -Infinity
      invalidatePlay()
      editingTimelineRef.current = false
      pendingRef.current = null
      lastAppliedRef.current = null
      videoRef.current?.pause()
      mediaBridgeRef.current?.handleSocketDisconnect()
    }

    socket.on('media:state', onMediaState)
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
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisibility)
      socket.off('media:state', onMediaState)
      socket.off('playback:state', onPlaybackState)
      socket.off('playback:sync-response', onSyncResponse)
      socket.off('room:error', onRoomError)
      socket.off('room:joined', onRoomJoined)
      socket.off('disconnect', onDisconnect)
    }
  }, [
    acceptManual,
    applyRemotePlayback,
    cancelRemoval,
    invalidatePlay,
    mediaBridgeRef,
    onClearSubtitleState,
    onError,
    roomId,
    sendSnapshot,
    socket,
    videoRef,
  ])

  // Callback identity changes can rebuild the socket listeners. They must not
  // cancel an in-flight play promise or clear a command waiting for its ack.
  // Only changing room/socket ownership or unmounting ends those operations.
  useEffect(
    () => () => {
      pendingRef.current = null
      afterCommandRef.current = null
      removalRef.current = null
      playRequestRef.current = null
    },
    [roomId, socket],
  )

  const sendPlaybackCommand = useCallback(
    async (action: Command['action'], positionSeconds: number) => {
      const mediaId = mediaStateRef.current?.media?.mediaId
      const canonical = playbackRef.current
      if (
        removalRef.current ||
        !(action === 'seek' ? maySeek : mayPlay) ||
        !mediaId ||
        !canonical ||
        !socket.connected ||
        !hydratedRef.current ||
        mediaBridgeRef.current?.localStatusRef.current !== 'ready' ||
        canonical.mediaId !== mediaId
      )
        return
      const command = { action, positionSeconds }
      const active = pendingRef.current
      if (active && active.mediaId === mediaId) {
        // Consecutive seeks supersede each other. Preserve play/pause order.
        if (action === 'seek' && active.queue.at(-1)?.action === 'seek')
          active.queue.pop()
        active.queue.push(command)
        return
      }
      const batch: PendingCommands = { mediaId, current: command, queue: [] }
      pendingRef.current = batch
      let revision = canonical.revision
      let acceptedSeek = false
      while (pendingRef.current === batch) {
        const result = await new Promise<FeatureAck<PlaybackState>>(
          (resolve) => {
            socket.timeout(8000).emit(
              'playback:command',
              {
                roomId,
                mediaId,
                expectedRevision: revision,
                serverSessionId: canonical.serverSessionId,
                ...batch.current,
              },
              (timeout, response) =>
                resolve(
                  timeout
                    ? featureFailure('The room server did not respond.')
                    : response,
                ),
            )
          },
        )
        if (pendingRef.current !== batch) return
        if (!result.ok) {
          onError(result.error.message)
          if (socket.connected) sendSnapshot()
          break
        }
        if (!applyRemotePlayback(result.value)) break
        revision = result.value.revision
        if (batch.current.action === 'seek') acceptedSeek = true
        const next = batch.queue.shift()
        if (!next || playbackRef.current?.revision !== revision) break
        batch.current = next
      }
      pendingRef.current = null
      const queuedRemoval = afterCommandRef.current
      afterCommandRef.current = null
      queuedRemoval?.()
      const latest = playbackRef.current
      if (
        acceptedSeek &&
        latest?.revision === revision &&
        latest.serverSessionId === canonical.serverSessionId
      )
        reconcilePlayback(latest, 'seek:ack')
      else applyCurrentPlayback()
    },
    [
      applyCurrentPlayback,
      applyRemotePlayback,
      mayPlay,
      maySeek,
      mediaBridgeRef,
      onError,
      reconcilePlayback,
      roomId,
      sendSnapshot,
      socket,
    ],
  )

  const requestedPosition = useCallback((video: HTMLVideoElement) => {
    const active = pendingRef.current
    return active
      ? (active.queue.at(-1) ?? active.current).positionSeconds
      : video.currentTime
  }, [])

  const togglePlayback = useCallback(() => {
    const video = videoRef.current
    if (
      removalRef.current ||
      !video ||
      mediaBridgeRef.current?.localStatusRef.current !== 'ready'
    )
      return
    const active = pendingRef.current
    let playing = playbackRef.current?.isPlaying ?? false
    if (active)
      for (const command of [active.current, ...active.queue]) {
        if (command.action !== 'seek') playing = command.action === 'play'
      }
    const position = requestedPosition(video)
    // Keep the user gesture for the host. A rejected command reconciles to
    // the last accepted state, and a pending command fences older snapshots.
    if (!playing && !active && !video.seeking && video.readyState >= 2)
      startPlaying(video)
    const duration =
      mediaBridgeRef.current?.duration ??
      mediaStateRef.current?.media?.durationSeconds ??
      0
    void sendPlaybackCommand(
      playing ? 'pause' : 'play',
      !playing && position >= duration ? 0 : position,
    )
  }, [
    mediaBridgeRef,
    requestedPosition,
    sendPlaybackCommand,
    startPlaying,
    videoRef,
  ])

  const enablePlayback = useCallback(() => {
    invalidatePlay()
    applyCurrentPlayback()
  }, [applyCurrentPlayback, invalidatePlay])

  const onDecoderEvent = useCallback(
    (event: SyntheticEvent<HTMLVideoElement>) => {
      const video = event.currentTarget
      const bridge = mediaBridgeRef.current
      if (
        !bridge ||
        video.src !== bridge.objectUrlRef.current ||
        videoRef.current !== video ||
        video.src === bridge.failedUrlRef.current
      )
        return
      const status = sampleDecoder(video)
      if (event.type !== 'timeupdate')
        tracePlayback(
          event.type,
          'decoder',
          video,
          playbackRef.current,
          socket.connected,
        )
      if (
        event.type === 'timeupdate' ||
        event.type === 'seeked' ||
        event.type === 'ended'
      )
        setCurrentTime(video.currentTime)
      if (event.type === 'playing') onWake()
      // Only a pending room operation or a playback stall requires immediate
      // reconciliation. A browser-initiated seek gets the ordinary drift check.
      if (
        status === 'waiting' ||
        status === 'seeking' ||
        status === 'loading'
      ) {
        if (status === 'waiting' && !video.paused) deferredRef.current = true
        return
      }
      if (status === 'error') return
      if (bridge.progressiveRef.current && !bridge.playerCanPlayRef.current)
        return
      if (
        !bridge.playerCanPlayRef.current &&
        video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
      ) {
        bridge.handleCanPlayReady(video)
      }
      if (deferredRef.current && !video.ended && event.type !== 'timeupdate')
        applyCurrentPlayback()
    },
    [
      applyCurrentPlayback,
      mediaBridgeRef,
      onWake,
      sampleDecoder,
      socket,
      videoRef,
    ],
  )

  const removeShared = useCallback(
    (id: string) => {
      if (removalRef.current || !mayRemove || !socket.connected) return
      removalRef.current = id
      setRemoving(true)
      setConfirmId(null)
      onError('')
      const send = () => {
        const state = playbackRef.current
        if (
          state?.mediaId !== id ||
          !state.serverSessionId ||
          !hydratedRef.current ||
          mediaStateRef.current?.media?.mediaId !== id ||
          !socket.connected
        ) {
          cancelRemoval()
          onError('Playback changed. Check the room and try again.')
          return
        }
        socket.timeout(8000).emit(
          'media:remove',
          {
            roomId,
            mediaId: id,
            expectedRevision: state.revision,
            serverSessionId: state.serverSessionId,
          },
          (timeout, result) => {
            // The versioned broadcast normally arrives before the acknowledgement.
            if (removalRef.current !== id) return
            cancelRemoval()
            if (timeout)
              onError('Removal unconfirmed. Check the room and try again.')
            else if (!result.ok) onError(result.error.message)
            if (socket.connected) sendSnapshot()
          },
        )
      }
      if (pendingRef.current) afterCommandRef.current = send
      else send()
    },
    [cancelRemoval, mayRemove, onError, roomId, sendSnapshot, socket],
  )

  const requestRemove = useCallback(
    (mediaId: string) => {
      if (roomParticipantsCount > 1) setConfirmId(mediaId)
      else removeShared(mediaId)
    },
    [removeShared, roomParticipantsCount],
  )

  const resetDecoderTiming = useCallback(() => {
    seekCostSecondsRef.current = 0
    seekStartedRef.current = null
    setPlayerStatus('loading')
  }, [])

  const markSeekDeferred = useCallback(() => {
    deferredRef.current = true
    lastAppliedRef.current = null
  }, [])

  const onSeekStart = useCallback(() => {
    editingTimelineRef.current = true
  }, [])

  const onSeekCancel = useCallback(() => {
    editingTimelineRef.current = false
    applyCurrentPlayback()
  }, [applyCurrentPlayback])

  const onSeekCommit = useCallback(
    (positionSeconds: number) => {
      editingTimelineRef.current = false
      void sendPlaybackCommand('seek', positionSeconds)
    },
    [sendPlaybackCommand],
  )

  const onVideoEnded = useCallback(
    (event: SyntheticEvent<HTMLVideoElement>) => {
      onDecoderEvent(event)
      if (
        event.currentTarget.ended &&
        mayPlay &&
        !pendingRef.current &&
        playbackRef.current?.isPlaying
      ) {
        const duration =
          mediaBridgeRef.current?.duration ??
          mediaStateRef.current?.media?.durationSeconds ??
          0
        void sendPlaybackCommand('pause', duration)
      }
    },
    [mayPlay, mediaBridgeRef, onDecoderEvent, sendPlaybackCommand],
  )

  const checkManualSync = useCallback(
    (localIsReady: boolean, duration: number) => {
      if (!manual.awaitingDecoder) return
      const video = videoRef.current
      if (
        !video ||
        !localIsReady ||
        !playback ||
        autoplayBlocked ||
        playFailure
      ) {
        finishSync(
          'Playback unavailable. Check local media and playback permissions.',
        )
        return
      }
      if (
        pendingRef.current ||
        editingTimelineRef.current ||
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
        finishSync('Playback synchronized.')
    },
    [
      autoplayBlocked,
      finishSync,
      manual.awaitingDecoder,
      playFailure,
      playback,
      playerStatus,
      videoRef,
    ],
  )

  return {
    mediaState,
    mediaStateRef,
    playback,
    playbackRef,
    hydratedRef,
    clockOffsetRef,
    retiredSessionsRef,
    removalRef,
    playerStatus: playerStatus as PlayerStatus,
    setPlayerStatus,
    currentTime,
    setCurrentTime,
    autoplayBlocked,
    playFailure,
    roundTrip,
    lastSync,
    removing,
    confirmId,
    setConfirmId,
    manual,
    invalidatePlay,
    resetPlaybackRefs,
    applyRemotePlayback,
    applyCurrentPlayback,
    acceptSelectedMedia,
    sendPlaybackCommand,
    requestedPosition,
    togglePlayback,
    enablePlayback,
    onDecoderEvent,
    removeShared,
    requestRemove,
    resetDecoderTiming,
    markSeekDeferred,
    onSeekStart,
    onSeekCancel,
    onSeekCommit,
    onVideoEnded,
    checkManualSync,
  }
}
