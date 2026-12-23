import { useLibraryTarget, MediaTransfer } from '../transfers/integration'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import {
  ArrowDown,
  ArrowUp,
  Disc3,
  Plus,
  Repeat,
  Shuffle,
  SkipBack,
  SkipForward,
  X,
} from 'lucide-react'
import { can } from '@foyer/contracts'
import type { MusicState, RoomSnapshot } from '@foyer/contracts'
import type { RoomSocket } from '../../lib/room-socket'
import {
  MediaTimeline,
  MediaPlayerShell,
  SyncIndicator,
  TransportControls,
  VolumeControl,
  timeLabel,
} from '../../components/media/Controls'
import {
  inspectAudio,
  audioDecodeProblem,
  audioMismatchReason,
  audioProblem,
  audioAccept,
  matchesAudio,
  type LocalTrack,
} from './audio'
import { Visualizer } from './Visualizer'
import VinylRecord from './VinylRecord'
import TiltedCard from '../../components/ui/TiltedCard'
import { useRoomMusic } from './useRoomMusic'
import { KeycapButton } from '../../components/ui/KeycapButton'
import Commands, { type Action } from '../../components/ui/Commands'
import './music.css'

type PresentationMode = 'vinyl' | 'artwork'

function readPresentationMode(): PresentationMode {
  try {
    return localStorage.getItem('afterhours.music.view') === 'artwork'
      ? 'artwork'
      : 'vinyl'
  } catch {
    return 'vinyl'
  }
}

function useObjectUrl(blob?: Blob) {
  const [value, setValue] = useState<{ blob: Blob; url: string }>()
  useEffect(() => {
    if (!blob) return
    const url = URL.createObjectURL(blob)
    setValue({ blob, url })
    return () => URL.revokeObjectURL(url)
  }, [blob])
  return value?.blob === blob ? value?.url : undefined
}

function useArtworkColor(art?: string) {
  const [color, setColor] = useState('#272727')
  useEffect(() => {
    if (!art) return
    const image = new Image()
    image.onload = () => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 8
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        if (!ctx) return
        ctx.drawImage(image, 0, 0, 8, 8)
        const pixels = ctx.getImageData(0, 0, 8, 8).data
        let r = 0,
          g = 0,
          b = 0
        for (let i = 0; i < pixels.length; i += 4) {
          r += pixels[i]
          g += pixels[i + 1]
          b += pixels[i + 2]
        }
        const muted = (n: number) =>
          Math.round(25 + Math.min(60, (n / 64) * 0.24))
        setColor(`rgb(${muted(r)}, ${muted(g)}, ${muted(b)})`)
      } catch {
        setColor('#272727')
      }
    }
    image.onerror = () => setColor('#272727')
    image.src = art
    return () => {
      image.onload = null
      image.onerror = null
    }
  }, [art])
  return art ? color : '#272727'
}

export default function MusicPlayer({
  room,
  socket,
  userId,
  compact,
  connected: transportConnected,
  outlet,
  roomActions = [],
}: {
  roomActions?: Action[]
  outlet?: HTMLElement | null
  room: RoomSnapshot
  socket: RoomSocket
  userId: string
  compact: boolean
  connected: boolean
}) {
  const { roomId } = room
  const {
    state,
    command,
    error,
    setError,
    offset,
    tick,
    synchronized: connected,
  } = useRoomMusic(socket, roomId, transportConnected)
  const [library, setLibrary] = useState(new Map<string, LocalTrack>())
  const [loading, setLoading] = useState(false)
  const [canPlay, setCanPlay] = useState('')
  const [decodeError, setDecodeError] = useState('')
  const [blocked, setBlocked] = useState(false)
  const [position, setPosition] = useState(0)
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null)
  const [displayMode, setDisplayMode] =
    useState<PresentationMode>(readPresentationMode)
  const changeDisplayMode = (mode: PresentationMode) => {
    setDisplayMode(mode)
    try {
      localStorage.setItem('afterhours.music.view', mode)
    } catch {
      /* Optional local preference. */
    }
  }
  const audio = useRef<HTMLAudioElement>(null)
  const context = useRef<AudioContext | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const matching = useRef(false)
  const mounted = useRef(true)
  const track = state?.queue.find((t) => t.id === state.trackId)
  const local = track ? library.get(track.fingerprint) : undefined
  const matched = track && matchesAudio(local, track) ? local : undefined
  const src = useObjectUrl(matched?.file),
    art = useObjectUrl(matched?.art)
  const artworkColor = useArtworkColor(art)
  const ready = !!src && canPlay === src && decodeError !== src
  const current = useRef(state)
  current.current = state
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (context.current) void context.current.close()
    }
  }, [])
  const [enableAttempt, enable] = useState(0)
  async function activate() {
    try {
      if (!audio.current || !window.AudioContext) return
      if (!context.current) {
        const ctx = new AudioContext()
        context.current = ctx
        await ctx.resume()
        if (!mounted.current || !audio.current || ctx.state !== 'running')
          return
        const node = ctx.createAnalyser()
        node.fftSize = 256
        ctx.createMediaElementSource(audio.current).connect(node)
        node.connect(ctx.destination)
        setAnalyser(node)
      } else await context.current.resume()
    } catch {
      /* Playback also works without Web Audio. */
    }
  }
  useEffect(() => {
    if (
      !connected ||
      !track ||
      !socket.connected ||
      state?.ready[userId] === ready
    )
      return
    socket
      .timeout(4000)
      .emit('music:ready', { roomId, trackId: track.id, ready }, () => {})
  }, [roomId, track?.id, state?.ready, userId, ready, socket, connected, tick])
  useEffect(() => {
    const el = audio.current
    if (!el) return
    if (!connected || !ready || !track || !state) {
      el.pause()
      return
    }
    const expected = Math.max(
      0,
      Math.min(
        track.duration,
        state.position +
          (state.playing
            ? (Date.now() + offset.current - state.updatedAt) / 1000
            : 0),
      ),
    )
    const drift = expected - el.currentTime
    if (Math.abs(drift) > 0.75 || (!state.playing && Math.abs(drift) > 0.05))
      el.currentTime = expected
    el.playbackRate =
      state.playing && Math.abs(drift) > 0.1 && Math.abs(drift) <= 0.75
        ? 1 + Math.sign(drift) * 0.025
        : 1
    if (!state.playing) {
      el.pause()
      setBlocked(false)
    } else if (el.ended && expected >= track.duration - 0.05) {
      command({ type: 'ended' })
    } else if (el.paused)
      void el.play().then(
        () => setBlocked(false),
        () => setBlocked(true),
      )
  }, [state, ready, track, connected, tick, offset, enableAttempt, command])
  useLibraryTarget('audio', (file) => load([file], false))
  async function load(files: File[], matchOnly: boolean) {
    if (loading || !files.length) return
    if (!connected || !state) {
      setError('Wait for the queue to reconnect, then add your files again.')
      return
    }
    if (files.length > 32) {
      setError('Choose up to 32 files at a time.')
      return
    }
    setLoading(true)
    setError('')
    const additions: LocalTrack[] = []
    const failures: string[] = []
    for (const file of files) {
      if (!mounted.current) return
      try {
        additions.push(await inspectAudio(file))
      } catch (cause) {
        failures.push(file.name + ' — ' + audioProblem(cause))
      }
    }
    if (!mounted.current) return
    setLibrary((old) => {
      const next = new Map(old)
      for (const t of additions) next.set(t.metadata.fingerprint, t)
      return next
    })
    if (!socket.connected)
      setError('Connection lost. Add your tracks again after reconnecting.')
    else if (!matchOnly && additions.length)
      command({ type: 'add', tracks: additions.map((t) => t.metadata) })
    if (failures.length)
      setError(
        failures.slice(0, 2).join(' ') +
          (failures.length > 2
            ? ' And ' + (failures.length - 2) + ' more unreadable tracks.'
            : ''),
      )
    else if (
      matchOnly &&
      !additions.some((t) =>
        current.current?.queue.some((q) => matchesAudio(t, q)),
      )
    ) {
      const queue = current.current?.queue ?? []
      const durationMismatch = additions.some((t) =>
        queue.some((q) => q.fingerprint === t.metadata.fingerprint),
      )
      setError(
        !queue.length
          ? 'The queue is empty. Add tracks first.'
          : durationMismatch
            ? 'Track durations differ. Choose the same edit or request the queued copy.'
            : 'No sampled audio matches a queued track. Choose the original or request a copy.',
      )
    }
    setLoading(false)
  }
  function pick(matchOnly: boolean) {
    matching.current = matchOnly
    input.current?.click()
  }
  function toggle() {
    void activate()
    if (blocked && state?.playing) {
      void audio.current?.play().then(
        () => {
          setBlocked(false)
          enable((n) => n + 1)
        },
        () => setBlocked(true),
      )
      return
    }
    command({ type: state?.playing ? 'pause' : 'play' })
  }
  const actions: Action[] = []
  if (connected && track) {
    if (
      (blocked || can(room, userId, 'musicPlay')) &&
      (ready || state?.playing)
    )
      actions.push({
        group: 'Music',
        label: state?.playing && !blocked ? 'Pause music' : 'Play music',
        key: ' ',
        run: toggle,
      })
    if (ready) {
      for (const delta of can(room, userId, 'musicSeek') ? [-5, 5] : [])
        actions.push({
          group: 'Music',
          label:
            delta < 0 ? 'Seek backward 5 seconds' : 'Seek forward 5 seconds',
          key: delta < 0 ? 'ArrowLeft' : 'ArrowRight',
          run: () =>
            command({
              type: 'seek',
              position: Math.max(
                0,
                Math.min(
                  track.duration,
                  (audio.current?.currentTime ?? 0) + delta,
                ),
              ),
            }),
        })
      actions.push({
        group: 'Music',
        label: 'Mute / unmute',
        key: 'm',
        run: () => {
          if (audio.current) audio.current.muted = !audio.current.muted
        },
      })
    }
    if (can(room, userId, 'skip'))
      actions.push({
        group: 'Music',
        label: 'Next track',
        run: () => command({ type: 'next' }),
      })
  }
  const controls = (
    <TransportControls
      playing={!!state?.playing && !blocked}
      onToggle={toggle}
      disabled={
        (!blocked && !can(room, userId, 'musicPlay')) ||
        !connected ||
        (!state?.playing && !ready)
      }
    />
  )
  const finished =
    !!track && !state?.playing && (state?.position ?? 0) >= track.duration
  function listeningStatus() {
    if (!transportConnected) return 'Reconnecting…'
    if (!connected || !state) return 'Syncing queue…'
    if (loading) return 'Reading local files…'
    if (decodeError && decodeError === src) return 'Audio unavailable'
    if (!track) return state.queue.length ? 'Choose a track' : 'Queue empty'
    if (!matched) return 'Choose your matching copy'
    if (blocked) return 'Tap play to enable audio'
    if (!ready) return 'Preparing audio…'
    if (state.playing) return 'Playing'
    return finished ? 'Playback ended' : 'Ready to listen'
  }
  const status = listeningStatus()
  return (
    <>
      <audio
        ref={audio}
        src={src}
        preload="auto"
        onCanPlay={(e) => setCanPlay(e.currentTarget.currentSrc)}
        onError={(event) => {
          if (src) {
            setDecodeError(src)
            setError(audioDecodeProblem(event.currentTarget.error?.code))
          }
        }}
        onLoadedMetadata={() => setPosition(0)}
        onTimeUpdate={(e) => setPosition(e.currentTarget.currentTime)}
        onEnded={() => {
          if (
            current.current?.playing &&
            can(room, userId, 'skip') &&
            ready &&
            current.current.trackId === track?.id
          )
            command({ type: 'ended' })
        }}
      />
      <input
        hidden
        multiple
        type="file"
        accept={audioAccept}
        ref={input}
        onChange={(e) => {
          void load(Array.from(e.target.files ?? []), matching.current)
          e.target.value = ''
        }}
      />
      {compact ? (
        track && (
          <MiniPlayer
            outlet={outlet}
            roomId={roomId}
            title={track.title}
            subtitle={
              (connected &&
                ready &&
                !blocked &&
                !finished &&
                !loading &&
                track.artist) ||
              status
            }
            art={art}
            controls={controls}
            next={connected ? () => command({ type: 'next' }) : undefined}
          />
        )
      ) : (
        <MediaPlayerShell
          outlet={outlet}
          className="listening-room"
          aria-label="Shared music player"
          data-music-playing={
            !!state?.playing && ready && !blocked ? 'true' : 'false'
          }
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            void load(Array.from(e.dataTransfer.files), false)
          }}
        >
          <div className="listen-main">
            <div
              className="ambient"
              style={{
                background: `radial-gradient(ellipse at top, ${artworkColor}, transparent 70%)`,
              }}
            />
            <header>
              <div className="listen-header-left">
                <div
                  className="presentation-toggle"
                  role="group"
                  aria-label="Player presentation mode"
                >
                  <button
                    type="button"
                    aria-pressed={displayMode === 'vinyl'}
                    onClick={() => changeDisplayMode('vinyl')}
                  >
                    Vinyl
                  </button>
                  <button
                    type="button"
                    aria-pressed={displayMode === 'artwork'}
                    onClick={() => changeDisplayMode('artwork')}
                  >
                    Cover
                  </button>
                </div>
              </div>
              <SyncIndicator>{status}</SyncIndicator>
              <Commands actions={[...actions, ...roomActions]} />
            </header>
            {displayMode === 'vinyl' ? (
              <VinylRecord
                art={art}
                playing={!!state?.playing && ready && !blocked}
              />
            ) : (
              <div className="artwork-stage">
                <TiltedCard
                  imageSrc={art}
                  altText={
                    track
                      ? `Album artwork for ${track.album || track.title}`
                      : 'Album artwork'
                  }
                  containerWidth="100%"
                  containerHeight="100%"
                  imageWidth="100%"
                  imageHeight="100%"
                  radius={6}
                  rotateAmplitude={5}
                  scaleOnHover={1.025}
                  perspective={1000}
                  smoothness={0.8}
                  glare={0.18}
                  shadow={0.25}
                  parallax={0.5}
                  floating={false}
                  flipOnClick={false}
                  showTooltip={false}
                  intro
                >
                  {!art && (
                    <div className="artwork-fallback" aria-hidden="true">
                      <Disc3 strokeWidth={0.9} />
                      <span>
                        {track ? track.album || track.title : 'Foyer'}
                      </span>
                    </div>
                  )}
                </TiltedCard>
              </div>
            )}
            {!track && (
              <div className="record-info">
                <h2>
                  {connected && state && !state.queue.length
                    ? 'Add your first track'
                    : status}
                </h2>
                {connected && state && !state.queue.length && (
                  <>
                    <p>
                      Drop audio here. Everyone listens from their own copy.
                    </p>
                    <KeycapButton
                      className="button"
                      disabled={loading || !can(room, userId, 'add')}
                      onClick={() => pick(false)}
                    >
                      <Plus size={15} /> Add tracks
                    </KeycapButton>
                  </>
                )}
              </div>
            )}
            {track && (
              <>
                <NowPlaying track={track} />
                <MediaTimeline
                  key={track?.id}
                  position={ready ? position : 0}
                  duration={track?.duration ?? 0}
                  disabled={
                    !can(room, userId, 'musicSeek') || !connected || !ready
                  }
                  onSeek={(position) => command({ type: 'seek', position })}
                />
                <div className="record-controls">
                  <button
                    title="Shuffle queue order"
                    aria-label="Shuffle queue order"
                    disabled={
                      !can(room, userId, 'shuffle') || !connected || !track
                    }
                    onClick={() => command({ type: 'shuffle' })}
                  >
                    <Shuffle />
                  </button>
                  <button
                    aria-label="Previous track"
                    title="Previous track"
                    disabled={
                      !can(room, userId, 'skip') || !connected || !track
                    }
                    onClick={() => command({ type: 'previous' })}
                  >
                    <SkipBack />
                  </button>
                  {controls}
                  <button
                    aria-label="Next track"
                    title="Next track"
                    disabled={
                      !can(room, userId, 'skip') || !connected || !track
                    }
                    onClick={() => command({ type: 'next' })}
                  >
                    <SkipForward />
                  </button>
                  <button
                    disabled={
                      !can(room, userId, 'repeat') || !connected || !track
                    }
                    aria-label={'Repeat ' + (state?.repeat ?? 'off')}
                    title={'Repeat ' + (state?.repeat ?? 'off')}
                    aria-pressed={!!state && state.repeat !== 'off'}
                    onClick={() =>
                      command({
                        type: 'repeat',
                        mode:
                          state?.repeat === 'off'
                            ? 'all'
                            : state?.repeat === 'all'
                              ? 'one'
                              : 'off',
                      })
                    }
                  >
                    <Repeat />
                    {state?.repeat === 'one' ? '1' : ''}
                  </button>
                </div>
                <div className="music-footer">
                  <VolumeControl element={audio} />
                  {analyser ? (
                    <Visualizer
                      analyser={
                        state?.playing && ready && !blocked ? analyser : null
                      }
                    />
                  ) : (
                    <button onClick={() => void activate()}>
                      Enable visualizer
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
          <aside className="queue">
            <header>
              <h3>Shared queue</h3>
              {state && (
                <span>
                  {state.queue.length}{' '}
                  {state.queue.length === 1 ? 'track' : 'tracks'}
                </span>
              )}
            </header>
            {!!state?.queue.length && (
              <div className="queue-actions">
                <button
                  disabled={
                    !can(room, userId, 'add') || loading || !connected || !state
                  }
                  onClick={() => pick(false)}
                >
                  <Plus size={15} /> Add tracks
                </button>
                <button
                  disabled={loading || !connected}
                  onClick={() => pick(true)}
                >
                  Match my files
                </button>
              </div>
            )}
            {loading && <p role="status">Reading local files…</p>}
            {!loading && !state?.queue.length && (
              <p className="queue-empty">
                {connected
                  ? 'Tracks you add will appear here.'
                  : 'Connecting to the shared queue…'}
              </p>
            )}
            <ol>
              {state?.queue.map((entry, i) => (
                <li
                  key={entry.id}
                  aria-current={track?.id === entry.id ? 'true' : undefined}
                >
                  <button
                    disabled={!can(room, userId, 'skip') || !connected}
                    className="queue-title"
                    title={entry.title}
                    onClick={() => command({ type: 'select', id: entry.id })}
                  >
                    <strong>{entry.title}</strong>
                    <small>
                      {matchesAudio(library.get(entry.fingerprint), entry)
                        ? entry.artist || timeLabel(entry.duration)
                        : 'Missing local file'}
                    </small>
                  </button>
                  <MediaTransfer
                    compact
                    asset={{
                      kind: 'audio',
                      key: entry.id,
                      fingerprint: entry.fingerprint,
                      duration: entry.duration,
                      title: entry.title,
                      file: matchesAudio(library.get(entry.fingerprint), entry)
                        ? library.get(entry.fingerprint)?.file
                        : undefined,
                      open: async (received) => {
                        let localTrack: LocalTrack
                        try {
                          localTrack = await inspectAudio(received)
                        } catch (cause) {
                          if (mounted.current) setError(audioProblem(cause))
                          return
                        }
                        if (
                          !mounted.current ||
                          !current.current?.queue.some((q) => q.id === entry.id)
                        )
                          return
                        const mismatch = audioMismatchReason(localTrack, entry)
                        if (mismatch) return setError(mismatch)
                        setLibrary((old) =>
                          new Map(old).set(entry.fingerprint, localTrack),
                        )
                      },
                    }}
                  />
                  <button
                    aria-label={'Move ' + entry.title + ' up'}
                    title={'Move ' + entry.title + ' up'}
                    disabled={!can(room, userId, 'move') || !connected || !i}
                    onClick={() =>
                      command({ type: 'move', id: entry.id, index: i - 1 })
                    }
                  >
                    <ArrowUp />
                  </button>
                  <button
                    aria-label={'Move ' + entry.title + ' down'}
                    title={'Move ' + entry.title + ' down'}
                    disabled={
                      !can(room, userId, 'move') ||
                      !connected ||
                      i === state.queue.length - 1
                    }
                    onClick={() =>
                      command({ type: 'move', id: entry.id, index: i + 1 })
                    }
                  >
                    <ArrowDown />
                  </button>
                  <button
                    disabled={!can(room, userId, 'remove') || !connected}
                    aria-label={'Remove ' + entry.title}
                    title={'Remove ' + entry.title}
                    onClick={() => command({ type: 'remove', id: entry.id })}
                  >
                    <X />
                  </button>
                </li>
              ))}
            </ol>
            <div className="listening-status">
              {room.participants.map((p) => (
                <small key={p.userId}>
                  {p.username} ·{' '}
                  {transportConnected
                    ? participantStatus(state, p)
                    : 'Presence unavailable'}
                </small>
              ))}
            </div>
          </aside>
        </MediaPlayerShell>
      )}
      {error && (
        <p className="music-error" role="alert">
          {error} <button onClick={() => setError('')}>Dismiss</button>
        </p>
      )}
    </>
  )
}
function participantStatus(
  state: MusicState | null,
  p: RoomSnapshot['participants'][number],
) {
  return !p.online
    ? 'Reconnecting'
    : !state?.trackId
      ? 'Online'
      : state?.ready[p.userId]
        ? 'File ready'
        : 'Waiting for file'
}

function MiniPlayer({
  outlet,
  roomId,
  title,
  subtitle,
  art,
  controls,
  next,
}: {
  outlet?: HTMLElement | null
  roomId: string
  title: string
  subtitle: string
  art?: string
  controls: React.ReactNode
  next?: () => void
}) {
  const player = (
    <aside className="mini-player" aria-label="Music mini-player">
      {art && <img src={art} alt="" />}
      <Link to={'/room/' + roomId + '/music'}>
        <strong>{title}</strong>
        <small>{subtitle}</small>
      </Link>
      {controls}
      <button
        aria-label="Next track"
        title="Next track"
        disabled={!next}
        onClick={next}
      >
        <SkipForward />
      </button>
    </aside>
  )
  return outlet ? createPortal(player, outlet) : player
}

function NowPlaying({ track }: { track: MusicState['queue'][number] }) {
  return (
    <div className="record-info">
      <h2 title={track.title}>{track.title}</h2>
      <p>
        {[track.artist || 'Unknown artist', track.album]
          .filter(Boolean)
          .join(' · ')}
      </p>
    </div>
  )
}
