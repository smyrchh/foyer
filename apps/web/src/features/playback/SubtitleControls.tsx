import { useLibraryTarget, MediaTransfer } from '../transfers/integration'
import {
  useImperativeHandle,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { CSSProperties, RefObject } from 'react'
import type {
  FeatureAck,
  SubtitleMetadata,
  SubtitleState,
  SubtitleStatus,
} from '@foyer/contracts'
import type { RoomSocket } from '../../lib/room-socket'
import {
  clampSubtitleOffset,
  prepareSubtitleFile,
  serializeWebVtt,
  subtitleMatches,
} from './subtitles'

type Prepared = Awaited<ReturnType<typeof prepareSubtitleFile>>

export type CaptionActions = {
  toggle: () => void
  adjust: (delta: number) => void
}
type Props = {
  embedded?: { file: File; tracks: import('./engine/plan').Caption[] }
  controls?: RefObject<CaptionActions>
  roomId: string
  userId: string
  mediaId: string | null
  isHost: boolean
  socket: RoomSocket
  videoRef: RefObject<HTMLVideoElement | null>
  onStatus: (status: SubtitleStatus) => void
  onTrack: (
    track: {
      src: string
      label: string
      language: string
      enabled: boolean
    } | null,
  ) => void
  onRoomState: (state: SubtitleState) => void
}

function failure<T>(message: string): FeatureAck<T> {
  return { ok: false, error: { code: 'SERVER_UNAVAILABLE', message } }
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
  const [roomState, setRoomState] = useState<SubtitleState | null>(null)
  const retiredSessions = useRef(new Set<string | undefined>())
  const roomStateRef = useRef<SubtitleState | null>(null)
  const [prepared, setPrepared] = useState<Prepared | null>(null)
  const preparedRef = useRef<Prepared | null>(null)
  const [trackUrl, setTrackUrl] = useState<string | null>(null)
  const [sharingFile, setSharingFile] = useState<File>()
  const [localStatus, setLocalStatus] = useState<SubtitleStatus>('skipped')
  const [offsetSeconds, setOffsetSeconds] = useState(0)
  const [enabled, setEnabled] = useState(true)
  const [color, setColor] = useState('white')
  const [fontSize, setFontSize] = useState(1.25)
  const [appearance, setAppearance] = useState<'soft' | 'high-contrast'>('soft')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    if (!problem) return
    const timer = window.setTimeout(() => setProblem(''), 6000)
    return () => window.clearTimeout(timer)
  }, [problem])
  useEffect(() => {
    setProblem('')
  }, [mediaId, roomState?.subtitle?.subtitleId])
  const reportKey = useRef('')
  const activeTrackKey = useRef('')
  const previousMediaId = useRef(mediaId)
  const extraction = useRef<AbortController | null>(null)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const [reading, setReading] = useState(false)
  useEffect(() => {
    setReading(false)
    return () => extraction.current?.abort()
  }, [embedded?.file, mediaId])

  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    preparedRef.current = prepared
  }, [prepared])
  useEffect(() => {
    roomStateRef.current = roomState
  }, [roomState])
  useEffect(() => {
    return () => {
      if (trackUrl) URL.revokeObjectURL(trackUrl)
    }
  }, [trackUrl])

  const createTrackUrl = useCallback((value: Prepared, offset: number) => {
    return URL.createObjectURL(
      new Blob([serializeWebVtt(value.cues, offset)], {
        type: 'text/vtt;charset=utf-8',
      }),
    )
  }, [])

  const reportReadiness = useCallback(
    async (
      state: SubtitleState,
      status: Exclude<SubtitleStatus, 'waiting'>,
    ) => {
      if (!state.subtitle || state.mediaId !== mediaId) return
      const key = `${state.subtitle.revision}:${status}`
      if (reportKey.current === key) return
      reportKey.current = key
      const result = await new Promise<FeatureAck<SubtitleState>>((resolve) => {
        socket.timeout(8000).emit(
          'subtitle:ready',
          {
            roomId,
            subtitleId: state.subtitle!.subtitleId,
            revision: state.subtitle!.revision,
            status,
          },
          (error, response) =>
            resolve(
              error ? failure('The room server did not respond.') : response,
            ),
        )
      })
      if (
        !mounted.current ||
        previousMediaId.current !== mediaId ||
        reportKey.current !== key
      )
        return
      if (!result.ok) {
        reportKey.current = ''
        setProblem(result.error.message)
      } else if (
        roomStateRef.current?.serverSessionId ===
          result.value.serverSessionId &&
        (roomStateRef.current?.revision ?? 0) <= result.value.revision
      ) {
        roomStateRef.current = result.value
        setRoomState(result.value)
      }
    },
    [mediaId, roomId, socket],
  )

  const applyRoomState = useCallback(
    (state: SubtitleState) => {
      const current = roomStateRef.current
      if (
        state.roomId !== roomId ||
        retiredSessions.current.has(state.serverSessionId)
      )
        return
      if (current) {
        if (current.serverSessionId !== state.serverSessionId)
          retiredSessions.current.add(current.serverSessionId)
        else if (current.revision > state.revision) return
      }
      roomStateRef.current = state
      setRoomState(state)
      onRoomState(state)
      const track = state.subtitle
      const local = preparedRef.current
      if (!track || state.mediaId !== mediaId) {
        activeTrackKey.current = ''
        if (trackUrl) {
          URL.revokeObjectURL(trackUrl)
          setTrackUrl(null)
        }
        if (!track) {
          preparedRef.current = null
          setPrepared(null)
          setSharingFile(undefined)
          reportKey.current = ''
          setLocalStatus('skipped')
          onStatus('skipped')
        }
        return
      }
      if (!local) {
        setLocalStatus('waiting')
        onStatus('waiting')
        return
      }
      const currentParticipantStatus = state.participants.find(
        (participant) => participant.userId === userId,
      )?.status
      if (currentParticipantStatus === 'skipped' && reportKey.current===state.revision+':skipped') {
        setLocalStatus('skipped')
        onStatus('skipped')
        return
      }
      if (!subtitleMatches(local, track)) {
        activeTrackKey.current = ''
        if (trackUrl) {
          URL.revokeObjectURL(trackUrl)
          setTrackUrl(null)
        }
        setLocalStatus('mismatch')
        onStatus('mismatch')
        void reportReadiness(state, 'mismatch')
        return
      }
      const nextKey = `${track.subtitleId}:${track.revision}:${local.fingerprint}:${offsetSeconds}`
      if (activeTrackKey.current !== nextKey) {
        const nextUrl = createTrackUrl(local, offsetSeconds)
        setTrackUrl(nextUrl)
        activeTrackKey.current = nextKey
        setEnabled(true)
      }
      setLocalStatus('ready')
      onStatus('ready')
      void reportReadiness(state, 'ready')
    },
    [
      createTrackUrl,
      mediaId,
      offsetSeconds,
      onRoomState,
      onStatus,
      reportReadiness,
      roomId,
      trackUrl,
      userId,
    ],
  )

  useEffect(() => {
    if (previousMediaId.current === mediaId) return
    previousMediaId.current = mediaId
    preparedRef.current = null
    setPrepared(null)
    setSharingFile(undefined)
    setLocalStatus('skipped')
    onStatus('skipped')
    reportKey.current = ''
    setOffsetSeconds(0)
    if (trackUrl) {
      URL.revokeObjectURL(trackUrl)
      setTrackUrl(null)
    }
  }, [mediaId, onStatus, trackUrl])

  useEffect(() => {
    const onState = (state: SubtitleState) => applyRoomState(state)
    const onSync = (response: {
      roomId: string
      subtitleState: SubtitleState
    }) => {
      if (response.roomId === roomId) applyRoomState(response.subtitleState)
    }
    const onDisconnect = () => {
      reportKey.current = ''
      if (roomStateRef.current?.subtitle) {
        setLocalStatus(preparedRef.current ? 'checking' : 'waiting')
        onStatus(preparedRef.current ? 'checking' : 'waiting')
      }
    }
    socket.on('subtitle:state', onState)
    socket.on('playback:sync-response', onSync)
    socket.on('disconnect', onDisconnect)
    return () => {
      socket.off('subtitle:state', onState)
      socket.off('playback:sync-response', onSync)
      socket.off('disconnect', onDisconnect)
    }
  }, [applyRoomState, onStatus, roomId, socket])

  useEffect(() => {
    const local=preparedRef.current
    if (trackUrl && roomState?.subtitle && local) {
      activeTrackKey.current = `${roomState.subtitle.subtitleId}:${roomState.subtitle.revision}:${local.fingerprint}:${offsetSeconds}`
      setTrackUrl(createTrackUrl(local,offsetSeconds))
    }
  }, [offsetSeconds])

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    video.style.setProperty('--subtitle-color', color)
    video.style.setProperty('--subtitle-font-size', `${fontSize}em`)
    video.style.setProperty(
      '--subtitle-background',
      appearance === 'soft' ? 'rgba(0,0,0,.78)' : '#000',
    )
    video.style.setProperty(
      '--subtitle-shadow',
      appearance === 'soft' ? '0 1px 2px #000' : '0 0 2px #000, 0 0 2px #000',
    )
    const updateMode = () => {
      for (const track of Array.from(video.textTracks))
        track.mode = trackUrl && enabled ? 'showing' : 'disabled'
    }
    updateMode()
    const timer = window.setTimeout(updateMode, 0)
    return () => window.clearTimeout(timer)
  }, [appearance, color, enabled, fontSize, trackUrl, videoRef])

  useEffect(() => {
    if (!trackUrl || !roomState?.subtitle) {
      onTrack(null)
      return
    }
    onTrack({
      src: trackUrl,
      label: roomState.subtitle.filename,
      language: roomState.subtitle.language ?? 'und',
      enabled,
    })
  }, [enabled, onTrack, roomState?.subtitle, trackUrl])

  const track = roomState?.subtitle ?? null
  const myStatus = roomState?.participants.find(
    (participant) => participant.userId === userId,
  )?.status
  const selectedName =
    prepared?.filename ?? track?.filename ?? 'No subtitle selected'
  const style = useMemo(
    () => ({ '--subtitle-font-size': `${fontSize}em` }) as CSSProperties,
    [fontSize],
  )

  async function publishSubtitle(value: Prepared | null) {
    if (!isHost || !mediaId) return
    setProblem('')
    setBusy(true)
    try {
      const metadata: Omit<SubtitleMetadata, 'revision'> | null = value
        ? {
            subtitleId: crypto.randomUUID(),
            filename: value.filename,
            format: value.format,
            language: value.language,
            sizeBytes: value.sizeBytes,
            fingerprint: value.fingerprint,
          }
        : null
      const result = await new Promise<FeatureAck<SubtitleState>>((resolve) => {
        socket
          .timeout(8000)
          .emit(
            'subtitle:select',
            { roomId, mediaId, subtitle: metadata },
            (error, response) =>
              resolve(
                error ? failure('The room server did not respond.') : response,
              ),
          )
      })
      if (!mounted.current || previousMediaId.current !== mediaId) return
      if (!result.ok) {
        setProblem(result.error.message)
        return
      }
      applyRoomState(result.value)
    } catch (error) {
      setProblem(
        error instanceof Error
          ? error.message
          : 'Could not prepare this subtitle file.',
      )
    } finally {
      setBusy(false)
    }
  }

  async function readEmbedded(id: number) {
    const track = embedded?.tracks.find((t) => t.id === id)
    if (!track?.supported || !embedded) return
    setProblem('')
    extraction.current?.abort()
    const controller = new AbortController()
    extraction.current = controller
    setReading(true)
    try {
      const { extractText } = await import('./matroska')
      const cues = await extractText(embedded.file, id, controller.signal)
      controller.signal.throwIfAborted()
      const language = /^[a-z]{2,3}$/i.test(track.language)
        ? track.language
        : 'und'
      await chooseFile(
        new File([serializeWebVtt(cues)], `Embedded-${id}.${language}.vtt`),
      )
    } catch (error) {
      if (!controller.signal.aborted)
        setProblem(
          error instanceof Error
            ? error.message
            : 'Could not extract embedded subtitles. Choose an SRT or VTT file.',
        )
    } finally {
      if (extraction.current === controller) setReading(false)
    }
  }

  useLibraryTarget('subtitle',file=>chooseFile(file))
  async function chooseFile(file?: File, matching?: SubtitleMetadata) {
    if (!file) return
    setProblem('')
    setBusy(true)
    setLocalStatus('checking')
    onStatus('checking')
    try {
      const value = await prepareSubtitleFile(file)
      if(!mounted.current || previousMediaId.current!==mediaId) return
      if (matching && roomStateRef.current?.subtitle?.subtitleId !== matching.subtitleId) return
      reportKey.current=''
      preparedRef.current = value
      setPrepared(value)
      setSharingFile(file)
      if (isHost && !matching) {
        await publishSubtitle(value)
        return
      }
      const current = roomStateRef.current
      if (!current?.subtitle || current.mediaId !== mediaId) {
        setLocalStatus('waiting')
        onStatus('waiting')
        setProblem('The host has not selected a room subtitle yet.')
        return
      }
      applyRoomState(current)
      // Show guidance once per selection, never on every room sync.
      if (!subtitleMatches(value, current.subtitle))
        setProblem('Subtitle files differ. Choose the same track or SRT/VTT as the host.')
    } catch (error) {
      if (!mounted.current || previousMediaId.current !== mediaId) return
      setLocalStatus('unsupported')
      onStatus('unsupported')
      if (roomStateRef.current?.subtitle)
        void reportReadiness(roomStateRef.current, 'unsupported')
      setProblem(
        error instanceof Error
          ? error.message
          : 'Could not read this subtitle file.',
      )
    } finally {
      setBusy(false)
    }
  }

  async function skipSubtitles() {
    setProblem('')
    if (isHost) await publishSubtitle(null)
    else if (roomStateRef.current?.subtitle)
      await reportReadiness(roomStateRef.current, 'skipped')
    setEnabled(false)
    setLocalStatus('skipped')
    onStatus('skipped')
  }

  function toggleCaptions() {
    const nextEnabled = !enabled
    setEnabled(nextEnabled)
    const state = roomStateRef.current
    if (nextEnabled && state?.subtitle && preparedRef.current)
      void reportReadiness(state, 'ready')
  }

  useImperativeHandle(controls, () => ({
    toggle: toggleCaptions,
    adjust: (delta) =>
      setOffsetSeconds((value) => clampSubtitleOffset(value + delta)),
  }))

  const offsetLabel = `${offsetSeconds > 0 ? '+' : ''}${offsetSeconds.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')} s`

  return (
    <section
      className="subtitle-settings"
      aria-label="Subtitle settings"
      style={style}
    >
      {track && (
        <MediaTransfer
          asset={{
            key: track.subtitleId,fingerprint:track.fingerprint,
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
              {trackUrl && !enabled ? 'Off on this device' : !track && localStatus === 'skipped' ? 'Optional' : localStatus}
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
                <button
                  type="button"
                  onClick={() => extraction.current?.abort()}
                >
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
            onClick={() =>
              setOffsetSeconds((value) => clampSubtitleOffset(value - 0.25))
            }
          >
            −
          </button>
          <button
            type="button"
            aria-label="Move subtitles later by 0.25 seconds"
            disabled={offsetSeconds >= 10}
            onClick={() =>
              setOffsetSeconds((value) => clampSubtitleOffset(value + 0.25))
            }
          >
            +
          </button>
          <button
            type="button"
            className="text-button"
            disabled={offsetSeconds === 0}
            onClick={() => setOffsetSeconds(0)}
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
            onChange={(event) => setFontSize(Number(event.currentTarget.value))}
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
        {track && !trackUrl && localStatus === 'waiting' ? 'Choose the matching track on this device or skip subtitles.'
          : track
          ? 'Share subtitle files only with trusted participants.'
          : embedded && !embedded.tracks.length ? 'No embedded tracks. Choose a local SRT or WebVTT file.' : 'SRT and WebVTT supported. Share subtitle files only with trusted participants.'}
      </p>
    </section>
  )
}
