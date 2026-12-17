import { useEffect, useState, useRef } from 'react'
import {
  BrowserRouter,
  Navigate,
  Link,
  Route,
  Routes,
  useNavigate,
  useMatch,
} from 'react-router-dom'
import { Share2, Moon } from 'lucide-react'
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
import AppBackground, {
  type BackgroundProfile,
} from './components/ui/AppBackground'
import { KeycapButton } from './components/ui/KeycapButton'

import Commands, { type Action } from './components/ui/Commands'
import Invitation from './components/ui/Invitation'
import {
  parseInvite,
  rememberRoom,
  forgetRoom,
  isUnavailable,
} from './lib/invite'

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
// Never queue a create/join packet on a disconnected socket. A cold server
// can take longer than the operation timeout to accept the first connection.
function waitForConnection(socket: RoomSocket, signal: AbortSignal) {
  if (socket.connected) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(
      () =>
        finish('Still unable to connect. Check your connection and try again.'),
      45000,
    )
    const connected = () => finish()
    const cancel = () => finish('Room request cancelled.')
    const failed = (error: Error) => {
      if (!socket.active)
        finish(
          error.message === 'UNAUTHENTICATED'
            ? 'Your session has expired. Refresh to sign in again.'
            : 'Cannot connect to the room server. Try again.',
        )
    }
    function finish(message?: string) {
      window.clearTimeout(timer)
      socket.off('connect', connected)
      socket.off('connect_error', failed)
      signal.removeEventListener('abort', cancel)
      if (message) reject(new Error(message))
      else resolve()
    }
    signal.addEventListener('abort', cancel, { once: true })
    socket.once('connect', connected)
    socket.on('connect_error', failed)
    socket.connect()
  })
}

function useEntryConnection(socket: RoomSocket | null, id = '') {
  const request = useRef<AbortController>()
  const [slow, setSlow] = useState(false)
  useEffect(() => () => request.current?.abort(), [socket, id])
  async function connect(target: RoomSocket) {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    const timer = window.setTimeout(() => setSlow(true), 3000)
    try {
      await waitForConnection(target, controller.signal)
    } finally {
      window.clearTimeout(timer)
      setSlow(false)
    }
  }
  return { connect, slow }
}

function entryError(error: { code: string; message: string }) {
  if (isUnavailable(error.code))
    return error.message + ' Ask for a new invite or create a room.'
  if (error.code === 'ROOM_FULL')
    return error.message + ' Try again when someone leaves.'
  return error.message
}

function InvalidInvite() {
  return (
    <main className="entry">
      <div className="invalid-invite">
        <p role="alert">
          Invalid invitation link. Ask for a fresh link or enter the room ID.
        </p>
        <Link to="/">Back to Afterhours</Link>
      </div>
    </main>
  )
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
  const [lastRoom, setLastRoom] = useState(() => {
    const saved = localStorage.getItem('afterhours.lastRoom')
    return saved && roomIdSchema.safeParse(saved).success ? saved : null
  })
  function forget() {
    if (lastRoom) forgetRoom(lastRoom)
    setLastRoom(null)
  }
  const [busy, setBusy] = useState<'create' | 'join' | 'rejoin' | null>(null)
  const [error, setError] = useState('')
  const navigate = useNavigate()
  const validName = username.trim().length > 0 && username.trim().length <= 32
  const entry = useEntryConnection(socket)
  async function withSocket<T>(action: (socket: RoomSocket) => Promise<T>) {
    if (!identity)
      throw new Error(authError || 'Authentication is still starting.')
    if (!socket)
      throw new Error('Room server is connecting. Try again shortly.')
    await entry.connect(socket)
    return action(socket)
  }
  async function create() {
    setBusy('create')
    setError('')
    try {
      localStorage.setItem('afterhours.username', username.trim())
      const result = await withSocket((s) =>
        getAck(s, 'room:create', { username: username.trim() } as never),
      )
      if (!result.ok) throw new Error(result.error.message)
      rememberRoom(result.room.roomId)
      onJoined(result.room)
      navigate(`/room/${result.room.roomId}`, { state: { autoJoin: true } })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create room.')
    } finally {
      setBusy(null)
    }
  }
  async function join(previous?: string) {
    if (busy) return
    const parsed = parseInvite(previous ?? roomId)
    if (!parsed) {
      setError('Enter a valid room invitation URL or UUID.')
      return
    }
    setBusy(previous ? 'rejoin' : 'join')
    setError('')
    try {
      localStorage.setItem('afterhours.username', username.trim())
      const result = await withSocket((s) =>
        getAck(s, 'room:join', {
          roomId: parsed,
          username: username.trim(),
        } as never),
      )
      if (!result.ok) {
        if (parsed === lastRoom && isUnavailable(result.error.code)) forget()
        throw new Error(entryError(result.error))
      }
      rememberRoom(result.room.roomId)
      onJoined(result.room)
      navigate(`/room/${result.room.roomId}`, { state: { autoJoin: true } })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not join room.')
    } finally {
      setBusy(null)
    }
  }
  const canJoin = !!socket && validName && !authLoading && !busy
  return (
    <main className="entry">
      <div className="entry-top">
        <span>afterhours.</span>
        <div className="entry-actions">
          <Commands
            actions={
              lastRoom && canJoin
                ? [
                    {
                      label: 'Rejoin last room',
                      group: 'Room',
                      run: () => join(lastRoom),
                    },
                  ]
                : []
            }
          />
          <div ref={onToggleSlot} className="cat-toggle-slot" />
        </div>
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
            disabled={!canJoin}
            onClick={create}
          >
            {busy === 'create' ? 'Creating…' : 'Create room'}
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
              disabled={!canJoin}
              onClick={() => join()}
            >
              {busy === 'join' ? 'Joining…' : 'Join room'}
            </KeycapButton>
          </div>
          {lastRoom && (
            <section
              className="last-room"
              aria-label="Continue where you left off"
            >
              <strong>Continue where you left off</strong>
              <code>{lastRoom}</code>
              <div className="panel-actions">
                <KeycapButton
                  className="button secondary-button"
                  disabled={!canJoin}
                  onClick={() => join(lastRoom)}
                >
                  {busy === 'rejoin' ? 'Rejoining…' : 'Rejoin room'}
                </KeycapButton>
                <button
                  className="text-button"
                  disabled={!!busy}
                  onClick={forget}
                >
                  Forget room
                </button>
              </div>
            </section>
          )}
          {entry.slow && (
            <p role="status">Waking the room server… This can take a moment.</p>
          )}
          {authError && (
            <button className="text-button" onClick={() => location.reload()}>
              Retry sign-in
            </button>
          )}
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
  const [sharing, setSharing] = useState(false)
  const shortRoute = useMatch('/r/:code')
  const shortId = shortRoute && parseInvite(shortRoute.pathname)
  const roomRoute = useMatch('/room/:roomId/*')
  const roomId =
    roomRoute && roomIdSchema.safeParse(roomRoute.params.roomId).success
      ? roomRoute.params.roomId!.toLowerCase()
      : ''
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
  const entry = useEntryConnection(socket, roomId)
  const activeId = useRef(shortId || roomId)
  const [restoring, setRestoring] = useState(
    () =>
      !!activeId.current &&
      localStorage.getItem('afterhours.room.' + activeId.current) === '1',
  )
  const [slowRestore, setSlowRestore] = useState(false)
  useEffect(() => {
    if (!restoring || connected) {
      setSlowRestore(false)
      return
    }
    const timer = window.setTimeout(() => setSlowRestore(true), 8000)
    return () => window.clearTimeout(timer)
  }, [restoring, connected])
  const setActiveId = (id: string) => {
    activeId.current = id
  }
  const navigate = useNavigate()
  const activeRoom = room?.roomId === roomId ? room : null
  useEffect(() => {
    setSharing(false)
  }, [roomId, listening])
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
    setConnected(false)
    setSocket(s)
    const state = (r: RoomSnapshot) => {
      if (r.status === 'open') {
        setRoom(r)
        setRestoring(false)
        setActiveId(r.roomId)
      } else {
        forgetRoom(r.roomId)
        setActiveId('')
        setRoom(null)
        setRestoring(false)
        setError(
          r.status === 'expired'
            ? 'This room expired. Ask for a new invite.'
            : 'This room has closed. Create a new room to continue.',
        )
      }
    }
    const updateActiveRoom = (r: RoomSnapshot) => {
      if (r.roomId === activeId.current) state(r)
    }
    s.on('room:state', updateActiveRoom)
    s.on('room:presence', updateActiveRoom)
    s.on('room:joined', (r) => {
      rememberRoom(r.roomId)
      state(r)
    })
    s.on('room:error', (roomError) => {
      if (
        !roomError.code.startsWith('ROOM_') &&
        !['MEMBERSHIP_NOT_FOUND', 'RATE_LIMITED'].includes(roomError.code)
      )
        return
      if (
        ['ROOM_EXPIRED', 'MEMBERSHIP_NOT_FOUND'].includes(roomError.code) &&
        activeId.current
      ) {
        if (roomError.code === 'ROOM_EXPIRED') forgetRoom(activeId.current)
        else localStorage.removeItem('afterhours.room.' + activeId.current)
        setActiveId('')
        setRoom(null)
      }
      setRestoring(false)
      setError(entryError(roomError))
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
          if (!s.connected || activeId.current !== id) return
          setRestoring(false)
          if (!reply.ok) {
            setRoom(null)
            if (isUnavailable(reply.error.code)) forgetRoom(id)
            setError(entryError(reply.error))
          }
        })
      }
    })
    s.on('disconnect', () => setConnected(false))
    s.on('connect_error', (e) => {
      if (!s.active)
        setError(
          e.message === 'UNAUTHENTICATED'
            ? 'Your session is invalid. Refresh to create a new session.'
            : 'Connection failed. Try joining again.',
        )
    })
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
    try {
      await entry.connect(socket)
    } catch (cause) {
      setBusy(false)
      if (cause instanceof Error) setError(cause.message)
      return
    }
    const result = await getAck(socket, 'room:join', {
      roomId,
      username: username.trim(),
    } as never)
    if (result.ok) {
      setRoom(result.room)
      localStorage.setItem('afterhours.username', username.trim())
      rememberRoom(roomId)
    } else setError(entryError(result.error))
    setBusy(false)
  }
  async function leave() {
    if (!socket) return
    const result = await getAck(socket, 'room:leave', { roomId } as never)
    if (result.ok) {
      setRoom(null)
      if (result.room.status === 'closed') forgetRoom(roomId)
      else localStorage.removeItem(`afterhours.room.${roomId}`)
      setActiveId('')
      socket.disconnect()
      navigate('/')
    } else setError(result.error.message)
  }
  const roomActions: Action[] = [
    { group: 'Room', label: 'Invite to room', run: () => setSharing(true) },
    ...(connected ? [{ group: 'Room', label: 'Leave room', run: leave }] : []),
  ]
  return (
    <>
      <AppBackground profile={backgroundProfile} paused={focusMode} />
      <Routes>
        <Route
          path="/r/:code"
          element={
            shortId ? (
              <Navigate replace to={'/room/' + shortId} />
            ) : (
              <InvalidInvite />
            )
          }
        />
        <Route
          path="/"
          element={
            <LandingPage
              auth={auth}
              socket={socket}
              onToggleSlot={setCatToggleSlot}
              onJoined={(r) => {
                setRestoring(false)
                setError('')
                setRoom(r)
                setActiveId(r.roomId)
              }}
            />
          }
        />
        <Route
          path="/room/:roomId/*"
          element={
            !roomId || !['', 'music'].includes(roomRoute?.params['*'] ?? '') ? (
              <InvalidInvite />
            ) : (
              <>
                <Navigation onToggleSlot={setCatToggleSlot} />
                <main className="container room-page">
                  <Link to="/" className="back-link">
                    ← Back to Afterhours
                  </Link>
                  <section
                    className={`room-card lobby${activeRoom ? ' has-watch-room' : ''}`}
                  >
                    {!activeRoom && (
                      <>
                        <h1>Join the room</h1>
                        <p className="room-id">
                          Room <code>{roomId}</code>
                        </p>
                      </>
                    )}
                    {authLoading ? (
                      <p role="status">Restoring your identity…</p>
                    ) : authError ? (
                      <p className="error" role="alert">
                        {authError}{' '}
                        <button
                          className="text-button"
                          onClick={() => location.reload()}
                        >
                          Retry sign-in
                        </button>
                      </p>
                    ) : restoring && !activeRoom && !error ? (
                      <p role="status">
                        {slowRestore
                          ? 'Still connecting to your room… '
                          : 'Rejoining your room…'}
                        {slowRestore && (
                          <button
                            className="text-button"
                            onClick={() => location.reload()}
                          >
                            Retry connection
                          </button>
                        )}
                      </p>
                    ) : activeRoom ? (
                      <>
                        <div className="lobby-actions">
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
                          <span role="status">
                            {connected ? 'Connected' : 'Reconnecting…'}
                          </span>
                          <KeycapButton
                            className="button secondary-button"
                            onClick={() => setSharing(true)}
                          >
                            <Share2 size={15} /> Invite
                          </KeycapButton>
                          {sharing && (
                            <Invitation
                              roomId={roomId}
                              close={() => setSharing(false)}
                            />
                          )}
                        </div>
                        {socket && identity && (
                          <>
                            {listening && <div ref={setMusicOutlet} />}
                            <div hidden={listening}>
                              <LocalPlaybackRoom
                                roomId={roomId}
                                userId={identity.userId}
                                key={roomId}
                                room={activeRoom}
                                socket={socket}
                                active={!listening}
                                roomActions={roomActions}
                                onFocusModeChange={setFocusMode}
                              />
                            </div>
                          </>
                        )}
                        <button
                          className="button leave-button"
                          disabled={!connected}
                          onClick={leave}
                        >
                          Leave room
                        </button>
                      </>
                    ) : (
                      <>
                        <Commands actions={[]} />
                        {entry.slow && (
                          <p role="status">Waking the room server…</p>
                        )}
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
                        className={
                          error.includes('copied') ? 'success' : 'error'
                        }
                      >
                        {error}
                      </p>
                    )}
                  </section>
                </main>
              </>
            )
          }
        />
        <Route path="*" element={<InvalidInvite />} />
      </Routes>
      {room && socket && identity && (
        <MusicPlayer
          key={room.roomId + identity.userId}
          room={room}
          socket={socket}
          userId={identity.userId}
          outlet={musicOutlet}
          roomActions={roomActions}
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
