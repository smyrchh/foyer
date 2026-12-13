import { useEffect, useState, useRef } from 'react'
import {
  BrowserRouter,
  Link,
  Route,
  Routes,
  useNavigate,
  useMatch,
} from 'react-router-dom'
import { Copy, Moon } from 'lucide-react'
import {
  roomIdSchema,
  type RoomAck,
  type RoomSnapshot,
} from '@afterhours/contracts'
import { getOrCreateSession } from './lib/auth'
import { supabase } from './lib/supabase'
import { connectRoomSocket, type RoomSocket } from './lib/room-socket'
import MusicPlayer from './features/music/MusicPlayer'
import LocalPlaybackRoom from './features/playback/LocalPlaybackRoom'
import RoomCat from './components/ui/RoomCat'
import AppBackground, { type BackgroundProfile } from './components/ui/AppBackground'
import { KeycapButton } from './components/ui/KeycapButton'

function Brand() {
  return (
    <Link className="brand" to="/" aria-label="Afterhours home">
      <span className="brand-icon">
        <Moon size={17} fill="currentColor" />
      </span>
      <span>
        afterhours<span className="brand-period">.</span>
      </span>
    </Link>
  )
}
function Navigation({
  onToggleSlot,
}: {
  onToggleSlot: (node: HTMLDivElement | null) => void
}) {
  return (
    <header className="site-header">
      <div className="container nav-inner">
        <Brand />
        <div ref={onToggleSlot} className="cat-toggle-slot" />
      </div>
    </header>
  )
}
function useIdentity() {
  const [identity, setIdentity] = useState<{
    userId: string
    token: string
  } | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let alive = true
    getOrCreateSession()
      .then((s) => {
        if (alive) {
          setIdentity({ userId: s.user.id, token: s.access_token })
          setLoading(false)
        }
      })
      .catch((e) => {
        if (alive) {
          setError(e instanceof Error ? e.message : 'Authentication failed.')
          setLoading(false)
        }
      })
    const { data } = supabase?.auth.onAuthStateChange((_event, s) => {
      if (alive && s) setIdentity({ userId: s.user.id, token: s.access_token })
    }) ?? { data: { subscription: { unsubscribe() {} } } }
    return () => {
      alive = false
      data.subscription.unsubscribe()
    }
  }, [])
  return { identity, error, loading }
}
function getAck(
  socket: RoomSocket,
  event: 'room:create' | 'room:join' | 'room:leave' | 'room:sync',
  input: never,
): Promise<RoomAck> {
  return new Promise((resolve) => {
    socket
      .timeout(8000)
      .emit(event, input as never, (err: Error | null, result: RoomAck) =>
        resolve(
          err
            ? {
                ok: false,
                error: {
                  code: 'SERVER_UNAVAILABLE',
                  message: 'The room server did not respond. Try again.',
                },
              }
            : result,
        ),
      )
  })
}
type IdentityState = ReturnType<typeof useIdentity>
function LandingPage({
  auth,
  socket,
  onJoined,
  onToggleSlot,
}: {
  auth: IdentityState
  socket: RoomSocket | null
  onJoined: (room: RoomSnapshot) => void
  onToggleSlot: (node: HTMLDivElement | null) => void
}) {
  const { identity, error: authError, loading: authLoading } = auth
  const [username, setUsername] = useState(
    localStorage.getItem('afterhours.username') ?? '',
  )
  const [roomId, setRoomId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const navigate = useNavigate()
  const validName = username.trim().length > 0 && username.trim().length <= 32
  async function withSocket<T>(action: (socket: RoomSocket) => Promise<T>) {
    if (!identity)
      throw new Error(authError || 'Authentication is still starting.')
    if (!socket)
      throw new Error('Room server is connecting. Try again shortly.')
    if (!socket.connected) {
      socket.connect()
    }
    return action(socket)
  }
  async function create() {
    setBusy(true)
    setError('')
    try {
      localStorage.setItem('afterhours.username', username.trim())
      const result = await withSocket((s) =>
        getAck(s, 'room:create', { username: username.trim() } as never),
      )
      if (!result.ok) throw new Error(result.error.message)
      localStorage.setItem(`afterhours.room.${result.room.roomId}`, '1')
      onJoined(result.room)
      navigate(`/room/${result.room.roomId}`, { state: { autoJoin: true } })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create room.')
    } finally {
      setBusy(false)
    }
  }
  async function join() {
    const target = roomId.trim()
    if (!target) {
      setError('Enter a room ID or invitation URL.')
      return
    }
    let parsed = target
    try {
      if (target.includes('/room/'))
        parsed =
          new URL(target).pathname.split('/').filter(Boolean).at(-1) ?? target
    } catch {
      /* A plain UUID is valid input too. */
    }
    if (!roomIdSchema.safeParse(parsed).success) {
      setError('Enter a valid room invitation URL or UUID.')
      return
    }
    setBusy(true)
    setError('')
    try {
      localStorage.setItem('afterhours.username', username.trim())
      const result = await withSocket((s) =>
        getAck(s, 'room:join', {
          roomId: parsed,
          username: username.trim(),
        } as never),
      )
      if (!result.ok) throw new Error(result.error.message)
      localStorage.setItem(`afterhours.room.${result.room.roomId}`, '1')
      onJoined(result.room)
      navigate(`/room/${result.room.roomId}`, { state: { autoJoin: true } })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not join room.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <main className="entry">
      <div className="entry-top">
        <span>afterhours.</span>
        <div ref={onToggleSlot} className="cat-toggle-slot" />
      </div>
      <section className="entry-content" aria-label="Create or join a room">
        <h1>
          afterhours<span>.</span>
        </h1>
        <div className="entry-form">
          <label htmlFor="username">Your name</label>
          <input
            id="username"
            autoComplete="nickname"
            maxLength={32}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="Enter your name"
          />
          <KeycapButton
            className="button full"
            disabled={!validName || authLoading || busy}
            onClick={create}
          >
            {busy ? 'Working…' : 'Create room'}
          </KeycapButton>
          <label htmlFor="room-id">Room ID or invite link</label>
          <div className="join-row">
            <input
              id="room-id"
              value={roomId}
              onChange={(e) => setRoomId(e.target.value)}
              placeholder="Paste an invite link or ID"
            />
            <KeycapButton
              className="button button-secondary"
              disabled={!validName || authLoading || busy}
              onClick={join}
            >
              Join room
            </KeycapButton>
          </div>
          {authLoading && <p role="status">Preparing your identity…</p>}
          {(error || authError) && (
            <p className="error" role="alert">
              {error || authError}
            </p>
          )}
        </div>
      </section>
      <div className="entry-foot">
        <span>Private rooms · Local files</span>
      </div>
    </main>
  )
}
function SessionRoutes() {
  const [musicOutlet, setMusicOutlet] = useState<HTMLDivElement | null>(null)
  const [catToggleSlot, setCatToggleSlot] = useState<HTMLDivElement | null>(
    null,
  )
  const [focusMode, setFocusMode] = useState(false)
  const roomRoute = useMatch('/room/:roomId/*')
  const roomId = roomRoute?.params.roomId ?? ''
  const listening = roomRoute?.params['*'] === 'music'
  const auth = useIdentity()
  const { identity, error: authError, loading: authLoading } = auth
  const [username, setUsername] = useState(
    localStorage.getItem('afterhours.username') ?? '',
  )
  const [room, setRoom] = useState<RoomSnapshot | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [connected, setConnected] = useState(false)
  const [socket, setSocket] = useState<RoomSocket | null>(null)
  const activeId = useRef(roomId)
  const setActiveId = (id: string) => {
    activeId.current = id
  }
  const navigate = useNavigate()
  const activeRoom = room?.roomId === roomId ? room : null
  const inviteUrl = `${location.origin}/room/${roomId}`
  const backgroundProfile: BackgroundProfile = !roomRoute
    ? 'landing'
    : !activeRoom
      ? 'room'
      : listening
        ? 'music'
        : 'video'
  useEffect(() => {
    if (!identity) return
    const s = connectRoomSocket(identity.token)
    setSocket(s)
    const state = (r: RoomSnapshot) => {
      if (r.status === 'open') {
        setRoom(r)
        setActiveId(r.roomId)
      } else setRoom(null)
    }
    const updateActiveRoom=(r:RoomSnapshot)=>{
      if (r.roomId===activeId.current) state(r)
    }
    s.on('room:state', updateActiveRoom)
    s.on('room:presence', updateActiveRoom)
    s.on('room:joined', state)
    s.on('room:error', (roomError) => {
      if (['ROOM_EXPIRED','MEMBERSHIP_NOT_FOUND'].includes(roomError.code) && activeId.current) {
        localStorage.removeItem('afterhours.room.' + activeId.current)
        setActiveId('')
        setRoom(null)
      }
      setError(roomError.message)
    })
    s.on('connect', () => {
      setConnected(true)
      setError('')
      const id = activeId.current
      if (id && localStorage.getItem(`afterhours.room.${id}`) === '1') {
        void getAck(s, 'room:join', {
          roomId: id,
          username: localStorage.getItem('afterhours.username') ?? '',
        } as never).then((reply) => {
          if (!reply.ok && s.connected && activeId.current === id) {
            setRoom(null)
            setError(reply.error.message)
          }
        })
      }
    })
    s.on('disconnect', () => setConnected(false))
    s.on('connect_error', (e) =>
      setError(
        e.message === 'UNAUTHENTICATED'
          ? 'Your session is invalid. Refresh to create a new session.'
          : 'Connection lost. Reconnecting…',
      ),
    )
    if (activeId.current) s.connect()
    return () => {
      s.disconnect()
      s.removeAllListeners()
    }
  }, [identity?.token])
  async function join() {
    if (!socket) return
    setBusy(true)
    setError('')
    if (!socket.connected) socket.connect()
    const result = await getAck(socket, 'room:join', {
      roomId,
      username: username.trim(),
    } as never)
    if (result.ok) {
      setRoom(result.room)
      localStorage.setItem('afterhours.username', username.trim())
      localStorage.setItem(`afterhours.room.${roomId}`, '1')
    } else setError(result.error.message)
    setBusy(false)
  }
  async function leave() {
    if (!socket) return
    const result = await getAck(socket, 'room:leave', { roomId } as never)
    if (result.ok) {
      setRoom(null)
      localStorage.removeItem(`afterhours.room.${roomId}`)
      setActiveId('')
      socket.disconnect()
      navigate('/')
    } else setError(result.error.message)
  }
  async function copy() {
    await navigator.clipboard.writeText(inviteUrl)
    setError('Invitation link copied.')
  }
  return (
    <>
      <AppBackground profile={backgroundProfile} paused={focusMode} />
      <Routes>
        <Route
          path="/"
          element={
            <LandingPage
              auth={auth}
              socket={socket}
              onToggleSlot={setCatToggleSlot}
              onJoined={(r) => {
                setRoom(r)
                setActiveId(r.roomId)
              }}
            />
          }
        />
        <Route
          path="/room/:roomId/*"
          element={
            <>
              <Navigation onToggleSlot={setCatToggleSlot} />
              <main className="container room-page">
                <Link to="/" className="back-link">
                  ← Back to Afterhours
                </Link>
                <section
                  className={`room-card lobby${activeRoom ? ' has-watch-room' : ''}`}
                >
                  <p className="eyebrow">PRIVATE ROOM</p>
                  <h1>{activeRoom ? 'Room' : 'Join the room'}</h1>
                  <p className="room-id">
                    Room <code>{roomId}</code>
                  </p>
                  {authLoading ? (
                    <p role="status">Restoring your identity…</p>
                  ) : authError ? (
                    <p className="error" role="alert">
                      {authError}
                    </p>
                  ) : activeRoom ? (
                    <>
                      <div className="lobby-actions">
                        <KeycapButton className="button" onClick={copy}>
                          <Copy size={15} />
                          Copy invitation link
                        </KeycapButton>
                        <span role="status">
                          {connected ? 'Connected' : 'Reconnecting…'}
                        </span>
                      </div>
                      {socket && identity && (
                        <>
                          <nav className="media-nav" aria-label="Room media">
                            <Link
                              aria-current={!listening ? 'page' : undefined}
                              to={'/room/' + roomId}
                            >
                              Watch
                            </Link>
                            <Link
                              aria-current={listening ? 'page' : undefined}
                              to={'/room/' + roomId + '/music'}
                            >
                              Music
                            </Link>
                          </nav>
                          {listening && <div ref={setMusicOutlet} />}
                          <div hidden={listening}>
                            <LocalPlaybackRoom
                              roomId={roomId}
                              userId={identity.userId}
                              key={roomId}
                              room={activeRoom}
                              socket={socket}
                              onFocusModeChange={setFocusMode}
                            />
                          </div>
                        </>
                      )}
                      <button className="button leave-button" onClick={leave}>
                        Leave room
                      </button>
                    </>
                  ) : (
                    <>
                      <label htmlFor="join-name">Your name</label>
                      <input
                        id="join-name"
                        maxLength={32}
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        placeholder="What should friends call you?"
                      />
                      <KeycapButton
                        className="button"
                        disabled={!username.trim() || busy || !socket}
                        onClick={join}
                      >
                        {busy ? 'Joining…' : 'Join room'}
                      </KeycapButton>
                    </>
                  )}
                  {error && (
                    <p
                      role="alert"
                      className={error.includes('copied') ? 'success' : 'error'}
                    >
                      {error}
                    </p>
                  )}
                </section>
              </main>
            </>
          }
        />
      </Routes>
      {room && socket && identity && (
        <MusicPlayer
          key={room.roomId + identity.userId}
          room={room}
          socket={socket}
          userId={identity.userId}
          outlet={musicOutlet}
          compact={!activeRoom || !listening}
          connected={connected}
        />
      )}
      <RoomCat toggleOutlet={catToggleSlot} />
    </>
  )
}
export default function App() {
  return (
    <BrowserRouter>
      <SessionRoutes />
    </BrowserRouter>
  )
}
