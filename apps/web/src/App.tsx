import Transfers from './features/transfers/Drawer'
import { TransferProvider } from './features/transfers/integration'
import { lazy, Suspense, useEffect, useState, useRef } from 'react'
import {
  BrowserRouter,
  Navigate,
  Link,
  Route,
  Routes,
  useNavigate,
  useMatch,
} from 'react-router-dom'
import {
  Share2,
  LogOut,
  Film,
  Music2,
  UserRound,
  Plus,
  LogIn,
  ArrowRight,
} from 'lucide-react'
import {
  roomIdSchema,
  type RoomAck,
  type RoomSnapshot,
} from '@afterhours/contracts'
import { getOrCreateSession } from './lib/auth'
import { supabase } from './lib/supabase'
import { connectRoomSocket, type RoomSocket } from './lib/room-socket'
import PublicLanding from './features/landing/PublicLanding'
import RoomCat from './components/ui/RoomCat'
import Wordmark from './components/ui/Wordmark'
import { KeycapButton } from './components/ui/KeycapButton'

import Commands, { type Action } from './components/ui/Commands'
import Invitation from './components/ui/Invitation'
import {
  parseInvite,
  rememberRoom,
  forgetRoom,
  isUnavailable,
} from './lib/invite'

const MusicPlayer = lazy(() => import('./features/music/MusicPlayer'))
const LocalPlaybackRoom = lazy(
  () => import('./features/playback/LocalPlaybackRoom'),
)

function useIdentity(enabled: boolean) {
  const [identity, setIdentity] = useState<{
    userId: string
    token: string
  } | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    if (!enabled) return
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
    const { data } = supabase?.auth.onAuthStateChange((event, s) => {
      if (alive && s) setIdentity({ userId: s.user.id, token: s.access_token })
      else if (alive && event === 'SIGNED_OUT') {
        setIdentity(null)
        setError('Your session expired. Refresh to join again.')
      }
    }) ?? { data: { subscription: { unsubscribe() {} } } }
    return () => {
      alive = false
      data.subscription.unsubscribe()
    }
  }, [enabled])
  return { identity, error, loading: enabled && loading }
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
  startEntry,
  onToggleSlot,
}: {
  auth: IdentityState
  socket: RoomSocket | null
  startEntry: () => void
  onJoined: (room: RoomSnapshot) => void
  onToggleSlot: (node: HTMLDivElement | null) => void
}) {
  const { identity, error: authError, loading: authLoading } = auth
  const [username, setUsername] = useState(
    localStorage.getItem('afterhours.username') ?? '',
  )
  const [roomId, setRoomId] = useState('')
  const [joining, setJoining] = useState(false)
  const inviteInput = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (joining) inviteInput.current?.focus()
  }, [joining])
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
  const pending = !!busy || authLoading || !!authError || (validName && !socket)
  return (
    <PublicLanding
      utilities={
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
      }
    >
      <form
        className="entry-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (!validName) {
            setError('Enter a name to use in the room.')
            document.getElementById('username')?.focus()
          } else if (canJoin) {
            if (joining) void join()
            else void create()
          }
        }}
      >
        <label className="entry-field">
          <UserRound size={18} aria-hidden="true" />
          <input
            id="username"
            aria-label="Your name"
            autoComplete="nickname"
            maxLength={32}
            required
            value={username}
            onChange={(e) => {
              startEntry()
              setUsername(e.target.value)
              setError('')
            }}
            placeholder="Your name"
          />
        </label>
        <div className="entry-buttons">
          <KeycapButton
            className="button start-room"
            type={joining ? 'button' : 'submit'}
            disabled={pending}
            onClick={
              joining
                ? () => {
                    if (canJoin) void create()
                    else document.getElementById('username')?.focus()
                  }
                : undefined
            }
          >
            <Plus size={18} /> {busy === 'create' ? 'Creating…' : 'Create room'}
          </KeycapButton>
          <KeycapButton
            className="button enter-invite"
            aria-controls="invite-entry"
            aria-expanded={joining}
            disabled={!!busy}
            onClick={() => {
              setJoining(!joining)
              setError('')
            }}
          >
            <LogIn size={17} /> Join room
          </KeycapButton>
        </div>
        <div hidden={!joining} id="invite-entry">
          <div className="entry-field">
            <input
              id="room-id"
              ref={inviteInput}
              aria-label="Room ID or invite link"
              required={joining}
              value={roomId}
              onChange={(e) => setRoomId(e.target.value)}
              placeholder="Room ID or invite link"
            />
            {joining && (
              <button type="submit" disabled={pending}>
                {busy === 'join' ? 'Joining…' : 'Join'} <ArrowRight size={16} />
              </button>
            )}
          </div>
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
                type="button"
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
          <button
            type="button"
            className="text-button"
            onClick={() => location.reload()}
          >
            Retry sign-in
          </button>
        )}
        {authLoading && <p role="status">Preparing your identity…</p>}
        {(error || authError) && (
          <p className="error" role="alert">
            {error || authError}
          </p>
        )}
      </form>
    </PublicLanding>
  )
}
function SessionRoutes() {
  const [musicOutlet, setMusicOutlet] = useState<HTMLDivElement | null>(null)
  const [catToggleSlot, setCatToggleSlot] = useState<HTMLDivElement | null>(
    null,
  )
  const [sharing, setSharing] = useState(false)
  const shortRoute = useMatch('/r/:code')
  const shortId = shortRoute && parseInvite(shortRoute.pathname)
  const roomRoute = useMatch('/room/:roomId/*')
  const roomId =
    roomRoute && roomIdSchema.safeParse(roomRoute.params.roomId).success
      ? roomRoute.params.roomId!.toLowerCase()
      : ''
  const listening = roomRoute?.params['*'] === 'music'
  // Visitors can explore the public page and demo without signing in.
  const [entering, setEntering] = useState(
    () =>
      !!roomId || !!shortId || !!localStorage.getItem('afterhours.username'),
  )
  const auth = useIdentity(entering || !!roomId || !!shortId)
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
  useEffect(() => {
    if (!identity) {
      setSocket(null)
      setConnected(false)
      setRoom(null)
      return
    }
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
    <TransferProvider room={room} socket={socket} self={identity?.userId}>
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
              startEntry={() => setEntering(true)}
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
                <main className="container room-page">
                  <section
                    className={`room-card lobby${activeRoom ? ' has-watch-room' : ''}`}
                  >
                    {!activeRoom && (
                      <>
                        <Link to="/" aria-label="Afterhours home">
                          <Wordmark />
                        </Link>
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
                        <header className="lobby-actions">
                          <Link to="/" aria-label="Afterhours home">
                            <Wordmark />
                          </Link>
                          <nav className="media-nav" aria-label="Room media">
                            <Link
                              aria-current={!listening ? 'page' : undefined}
                              to={'/room/' + roomId}
                            >
                              <Film size={16} /> Watch
                            </Link>
                            <Link
                              aria-current={listening ? 'page' : undefined}
                              to={'/room/' + roomId + '/music'}
                            >
                              <Music2 size={16} /> Music
                            </Link>
                          </nav>
                          <span
                            className="connection"
                            role="status"
                            data-connected={connected}
                          >
                            {connected ? 'Connected' : 'Reconnecting…'}
                          </span>
                          <Transfers />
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
                          <button
                            className="keycap leave-button"
                            aria-label="Leave room"
                            title="Leave room"
                            disabled={!connected}
                            onClick={leave}
                          >
                            <LogOut size={17} />
                          </button>
                        </header>
                        {socket && identity && (
                          <>
                            <div ref={setMusicOutlet} />
                            <div hidden={listening}>
                              <Suspense
                                fallback={<p role="status">Loading player…</p>}
                              >
                                <LocalPlaybackRoom
                                  roomId={roomId}
                                  userId={identity.userId}
                                  key={roomId}
                                  room={activeRoom}
                                  socket={socket}
                                  active={!listening}
                                  roomActions={roomActions}
                                />
                              </Suspense>
                            </div>
                          </>
                        )}
                      </>
                    ) : (
                      <>
                        <div className="join-commands">
                          <Commands actions={[]} />
                        </div>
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
                  <footer className="room-foot">
                    <Link to="/" className="back-link">
                      ← Back to Afterhours
                    </Link>
                    <div ref={setCatToggleSlot} className="cat-toggle-slot" />
                  </footer>
                </main>
              </>
            )
          }
        />
        <Route path="*" element={<InvalidInvite />} />
      </Routes>
      {room && socket && identity && (
        <Suspense fallback={null}>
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
        </Suspense>
      )}
      <RoomCat toggleOutlet={catToggleSlot} />
    </TransferProvider>
  )
}
export default function App() {
  return (
    <BrowserRouter>
      <SessionRoutes />
    </BrowserRouter>
  )
}
