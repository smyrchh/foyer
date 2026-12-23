import ErrorBoundary from './components/ui/ErrorBoundary'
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
import { can, roomIdSchema, type RoomSnapshot } from '@foyer/contracts'
import {
  useIdentity,
  useEntryConnection,
  getAck,
  entryError,
  scheduleRateLimitReconnect,
  socketRateLimitMessage,
} from './features/rooms/connection'
import RoomHeader from './features/rooms/RoomHeader'
import LandingPage from './features/landing/LandingPage'
import { connectRoomSocket, type RoomSocket } from './lib/room-socket'
import RoomCat from './components/ui/RoomCat'
import Wordmark from './components/ui/Wordmark'
import { KeycapButton } from './components/ui/KeycapButton'

import Commands, { type Action } from './components/ui/Commands'
import {
  shortInvite,
  parseInvite,
  rememberRoom,
  forgetRoom,
  isUnavailable,
} from './lib/invite'

const AppBackground = lazy(() => import('./components/ui/AppBackground'))
const MusicPlayer = lazy(() => import('./features/music/MusicPlayer'))
const LocalPlaybackRoom = lazy(
  () => import('./features/playback/LocalPlaybackRoom'),
)

function InvalidInvite() {
  return (
    <main className="entry">
      <div className="invalid-invite">
        <p role="alert">
          Invalid invitation link. Ask for a fresh link or enter the room ID.
        </p>
        <Link to="/">Back to Foyer</Link>
      </div>
    </main>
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
      !!roomId ||
      !!shortId ||
      !!localStorage.getItem('afterhours.username') ||
      Object.keys(localStorage).some((key) => /^sb-.*-auth-token$/.test(key)),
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
    let rateLimitRetry: number | undefined
    s.on('room:state', updateActiveRoom)
    s.on('room:presence', updateActiveRoom)
    s.on('room:joined', (r) => {
      rememberRoom(r.roomId)
      state(r)
    })
    s.on('room:error', (roomError) => {
      if (roomError.code === 'SESSION_EXPIRED') {
        setRestoring(false)
        setError(
          'Session expired. Refresh to reconnect. A new anonymous identity cannot recover previous memberships.',
        )
        return
      }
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
      if (rateLimitRetry !== undefined) {
        window.clearTimeout(rateLimitRetry)
        rateLimitRetry = undefined
      }
      setConnected(true)
      setError('')
      const id = activeId.current
      if (id && localStorage.getItem(`afterhours.room.${id}`) === '1') {
        void getAck(s, 'room:join', {
          roomId: id,
          username: localStorage.getItem('afterhours.username') ?? '',
        }).then((reply) => {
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
      if (e.message === 'RATE_LIMITED') {
        setConnected(false)
        setError(socketRateLimitMessage)
        if (rateLimitRetry === undefined)
          rateLimitRetry = scheduleRateLimitReconnect(s, () => {
            rateLimitRetry = undefined
          })
        return
      }
      if (!s.active)
        setError(
          e.message === 'UNAUTHENTICATED'
            ? 'Your session is invalid. Refresh to create a new session.'
            : 'Connection failed. Try joining again.',
        )
    })
    if (activeId.current) s.connect()
    return () => {
      if (rateLimitRetry !== undefined) window.clearTimeout(rateLimitRetry)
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
      invite: roomIdSchema.safeParse(location.hash.split('#invite=')[1]).data,
      username: username.trim(),
    })
    if (result.ok) {
      if (location.hash.startsWith('#invite='))
        history.replaceState(history.state, '', location.pathname)
      setRoom(result.room)
      localStorage.setItem('afterhours.username', username.trim())
      rememberRoom(roomId)
    } else setError(entryError(result.error))
    setBusy(false)
  }
  async function leave() {
    if (!socket) return
    const result = await getAck(socket, 'room:leave', { roomId })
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
    ...(room && identity && can(room, identity.userId, 'invite')
      ? [
          {
            group: 'Room',
            label: 'Invite to room',
            run: () => setSharing(true),
          },
        ]
      : []),
    ...(connected ? [{ group: 'Room', label: 'Leave room', run: leave }] : []),
  ]
  return (
    <TransferProvider room={room} socket={socket} self={identity?.userId}>
      {!activeRoom && !room && (
        <Suspense fallback={null}>
          <ErrorBoundary feature="Background">
            <AppBackground profile="landing" />
          </ErrorBoundary>
        </Suspense>
      )}
      <Routes>
        <Route
          path="/r/:code"
          element={
            shortId ? (
              <Navigate replace to={'/room/' + shortId + location.hash} />
            ) : (
              <InvalidInvite />
            )
          }
        />
        <Route
          path="/"
          element={
            <ErrorBoundary feature="Room view">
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
            </ErrorBoundary>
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
                        <Link to="/" aria-label="Foyer home">
                          <Wordmark />
                        </Link>
                        <h1>Join the room</h1>
                        <p>
                          Pick the name your friends will see. You can choose a
                          file once you’re inside.
                        </p>
                        <p className="room-id">
                          Room <code>{shortInvite(roomId).slice(3)}</code>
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
                        <ErrorBoundary
                          feature="Room controls"
                          key={activeRoom.roomId}
                        >
                          <RoomHeader
                            room={activeRoom}
                            socket={socket}
                            self={identity?.userId}
                            listening={listening}
                            connected={connected}
                            sharing={sharing}
                            setSharing={setSharing}
                            leave={leave}
                          />
                        </ErrorBoundary>
                        {socket && identity && (
                          <>
                            <div ref={setMusicOutlet} />
                            <div hidden={listening}>
                              <Suspense
                                fallback={<p role="status">Loading player…</p>}
                              >
                                <ErrorBoundary
                                  feature="Video player"
                                  key={roomId}
                                >
                                  <LocalPlaybackRoom
                                    roomId={roomId}
                                    userId={identity.userId}
                                    room={activeRoom}
                                    socket={socket}
                                    active={!listening}
                                    roomActions={roomActions}
                                  />
                                </ErrorBoundary>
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
                        <form
                          className="invitation-entry"
                          onSubmit={(event) => {
                            event.preventDefault()
                            if (username.trim() && !busy && socket) void join()
                          }}
                        >
                          <label htmlFor="join-name">Your name</label>
                          <input
                            id="join-name"
                            required
                            autoComplete="nickname"
                            maxLength={32}
                            value={username}
                            onChange={(e) => setUsername(e.target.value)}
                            placeholder="What should friends call you?"
                          />
                          <KeycapButton
                            className="button"
                            disabled={!username.trim() || busy || !socket}
                            type="submit"
                          >
                            {busy ? 'Joining…' : 'Join room'}
                          </KeycapButton>
                        </form>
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
                      ← Back to Foyer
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
          <ErrorBoundary
            feature="Music player"
            key={room.roomId + identity.userId}
          >
            <MusicPlayer
              room={room}
              socket={socket}
              userId={identity.userId}
              outlet={musicOutlet}
              roomActions={roomActions}
              compact={!activeRoom || !listening}
              connected={connected}
            />
          </ErrorBoundary>
        </Suspense>
      )}
      <ErrorBoundary feature="Room Cat">
        <RoomCat toggleOutlet={catToggleSlot} />
      </ErrorBoundary>
    </TransferProvider>
  )
}
export default function App() {
  return (
    <ErrorBoundary feature="Foyer">
      <BrowserRouter>
        <SessionRoutes />
      </BrowserRouter>
    </ErrorBoundary>
  )
}
