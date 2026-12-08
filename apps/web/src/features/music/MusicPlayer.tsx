import { useEffect, useRef, useState } from 'react'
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
import type { MusicState, RoomSnapshot } from '@afterhours/contracts'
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
  audioAccept,
  matchesAudio,
  type LocalTrack,
} from './audio'
import { Visualizer } from './Visualizer'
import { useRoomMusic } from './useRoomMusic'
import './music.css'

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

export default function MusicPlayer({
  room,
  socket,
  userId,
  compact,
  connected: transportConnected,
  outlet,
}: {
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
  async function load(files: File[], matchOnly: boolean) {
    if (loading || !files.length) return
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
      } catch {
        failures.push(file.name)
      }
    }
    if (!mounted.current) return
    setLibrary((old) => {
      const next = new Map(old)
      for (const t of additions) next.set(t.metadata.fingerprint, t)
      return next
    })
    if (!matchOnly && additions.length)
      command({ type: 'add', tracks: additions.map((t) => t.metadata) })
    if (failures.length) setError('Could not read: ' + failures.join(', '))
    else if (
      matchOnly &&
      !additions.some((t) =>
        current.current?.queue.some((q) => matchesAudio(t, q)),
      )
    )
      setError('These files do not match any queued track.')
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
  const controls = (
    <TransportControls
      playing={!!state?.playing && !blocked}
      onToggle={toggle}
      disabled={!connected || (!state?.playing && !ready)}
    />
  )
  const status = !connected
    ? 'Reconnecting…'
    : decodeError && decodeError === src
      ? 'Audio codec unavailable'
      : !track
        ? 'Queue empty'
        : !matched
          ? 'Choose your matching copy'
          : blocked
            ? 'Tap play to enable audio'
            : !ready
              ? 'Preparing audio…'
              : state?.playing
                ? 'Playing'
                : 'Ready to listen'
  return (
    <>
      <audio
        ref={audio}
        src={src}
        preload="auto"
        onCanPlay={(e) => setCanPlay(e.currentTarget.currentSrc)}
        onError={() => {
          if (src) setDecodeError(src)
        }}
        onLoadedMetadata={() => setPosition(0)}
        onTimeUpdate={(e) => setPosition(e.currentTarget.currentTime)}
        onEnded={() => {
          if (
            current.current?.playing &&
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
            roomId={roomId}
            title={track.title}
            subtitle={track.artist || status}
            art={art}
            controls={controls}
            next={() => command({ type: 'next' })}
          />
        )
      ) : (
        <MediaPlayerShell
          outlet={outlet}
          className="listening-room"
          aria-label="Shared music player"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            void load(Array.from(e.dataTransfer.files), false)
          }}
        >
          <div className="listen-main">
            {art && (
              <div
                className="ambient"
                style={{ backgroundImage: 'url(' + art + ')' }}
              />
            )}
            <header>
              <p className="eyebrow">NOW PLAYING</p>
              <SyncIndicator>{status}</SyncIndicator>
            </header>
            <NowPlaying track={track} art={art} />
            <MediaTimeline
              key={track?.id}
              position={ready ? position : 0}
              duration={track?.duration ?? 0}
              disabled={!connected || !track}
              onSeek={(position) => command({ type: 'seek', position })}
            />
            <div className="record-controls">
              <button
                title="Shuffle queue order"
                aria-label="Shuffle queue order"
                disabled={!track}
                onClick={() => command({ type: 'shuffle' })}
              >
                <Shuffle />
              </button>
              <button
                aria-label="Previous track"
                disabled={!track}
                onClick={() => command({ type: 'previous' })}
              >
                <SkipBack />
              </button>
              {controls}
              <button
                aria-label="Next track"
                disabled={!track}
                onClick={() => command({ type: 'next' })}
              >
                <SkipForward />
              </button>
              <button
                aria-label={'Repeat ' + state?.repeat}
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
                <Visualizer analyser={analyser} />
              ) : (
                <button onClick={() => void activate()}>
                  Enable visualizer
                </button>
              )}
            </div>
          </div>
          <aside className="queue">
            <header>
              <h3>Shared queue</h3>
              <span>{state?.queue.length ?? 0} tracks</span>
            </header>
            <div className="queue-actions">
              <button
                disabled={loading || !connected || !state}
                onClick={() => pick(false)}
              >
                <Plus size={15} /> Add tracks
              </button>
              <button disabled={loading || !track} onClick={() => pick(true)}>
                Match my files
              </button>
            </div>
            {loading && <p role="status">Reading local files…</p>}
            <ol>
              {state?.queue.map((entry, i) => (
                <li
                  key={entry.id}
                  aria-current={track?.id === entry.id ? 'true' : undefined}
                >
                  <button
                    className="queue-title"
                    onClick={() => command({ type: 'select', id: entry.id })}
                  >
                    <strong>{entry.title}</strong>
                    <small>
                      {matchesAudio(library.get(entry.fingerprint), entry)
                        ? entry.artist || timeLabel(entry.duration)
                        : 'Missing local file'}
                    </small>
                  </button>
                  <button
                    aria-label={'Move ' + entry.title + ' up'}
                    disabled={!i}
                    onClick={() =>
                      command({ type: 'move', id: entry.id, index: i - 1 })
                    }
                  >
                    <ArrowUp />
                  </button>
                  <button
                    aria-label={'Move ' + entry.title + ' down'}
                    disabled={i === state.queue.length - 1}
                    onClick={() =>
                      command({ type: 'move', id: entry.id, index: i + 1 })
                    }
                  >
                    <ArrowDown />
                  </button>
                  <button
                    aria-label={'Remove ' + entry.title}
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
                  {p.username} · {participantStatus(state, p)}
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
    ? 'Offline'
    : state?.ready[p.userId]
      ? 'File ready'
      : 'Waiting for file'
}

function MiniPlayer({
  roomId,
  title,
  subtitle,
  art,
  controls,
  next,
}: {
  roomId: string
  title: string
  subtitle: string
  art?: string
  controls: React.ReactNode
  next: () => void
}) {
  return (
    <aside className="mini-player" aria-label="Music mini-player">
      {art && <img src={art} alt="" />}
      <Link to={'/room/' + roomId + '/music'}>
        <strong>{title}</strong>
        <small>{subtitle}</small>
      </Link>
      {controls}
      <button aria-label="Next track" onClick={next}>
        <SkipForward />
      </button>
    </aside>
  )
}

function NowPlaying({
  track,
  art,
}: {
  track?: MusicState['queue'][number]
  art?: string
}) {
  return (
    <>
      <div className="record-art">
        {art ? (
          <img src={art} alt={'Cover for ' + (track?.album || track?.title)} />
        ) : (
          <Disc3 strokeWidth={0.65} />
        )}
      </div>
      <div className="record-info">
        <h2>{track?.title ?? 'Choose your first track'}</h2>
        <p>
          {track
            ? [track.artist || 'Unknown artist', track.album]
                .filter(Boolean)
                .join(' · ')
            : 'Drop audio files here to start a shared queue.'}
        </p>
      </div>
    </>
  )
}
