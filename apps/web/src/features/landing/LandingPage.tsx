import { useState, useRef, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { UserRound, Plus, LogIn, ArrowRight } from 'lucide-react'
import Library from '../transfers/Library'
import { Permissions } from '../rooms/RoomSettings'
import {
  legacy,
  type Profile,
  roomIdSchema,
  type RoomSnapshot,
} from '@afterhours/contracts'
import type { RoomSocket } from '../../lib/room-socket'
import {
  rememberRoom,
  forgetRoom,
  parseInvite,
  isUnavailable,
  shortInvite,
} from '../../lib/invite'
import Commands from '../../components/ui/Commands'
import { KeycapButton } from '../../components/ui/KeycapButton'
import {
  useEntryConnection,
  type useIdentity,
  getAck,
  entryError,
} from '../rooms/connection'
import PublicLanding from './PublicLanding'

type IdentityState = ReturnType<typeof useIdentity>
export default function LandingPage({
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
  const [name, rename] = useState('')
  const [persistent, keep] = useState(false)
  const [grants, change] = useState(legacy)
  const [profile, update] = useState<Profile>()
  const [notice, notify] = useState('')
  const edited = useRef(false)
  useEffect(() => {
    if (!socket || !identity) return
    let alive = true
    const reload = () =>
      socket.timeout(8000).emit('profile', null, (err, r) => {
        if (!alive) return
        if (err || !r?.ok) {
          notify('Saved rooms unavailable. Reconnect to refresh.')
          return
        }
        update(r.value)
        if (r.value.username && !edited.current) {
          setUsername(r.value.username)
          localStorage.setItem('afterhours.username', r.value.username)
        }
        if (!r.value.username && localStorage.getItem('afterhours.lastRoom'))
          notify(
            'This browser session has no saved profile. Your former anonymous account may be unavailable.',
          )
      })
    if (socket.connected) reload()
    else socket.connect()
    socket.on('connect', reload)
    return () => {
      alive = false
      socket.off('connect', reload)
    }
  }, [socket, identity])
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
        getAck(s, 'room:create', {
          username: username.trim(),
          persistent,
          grants,
          name: name.trim() || undefined,
        }),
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
      inviteInput.current?.focus()
      setError('Enter a valid room link, code or ID.')
      return
    }
    setBusy(previous ? 'rejoin' : 'join')
    setError('')
    try {
      localStorage.setItem('afterhours.username', username.trim())
      const result = await withSocket((s) =>
        getAck(s, 'room:join', {
          roomId: parsed,
          invite: roomIdSchema.safeParse(
            (previous ?? roomId).split('#invite=')[1],
          ).data,
          username: username.trim(),
        }),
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
          <Library self={identity?.userId} start={startEntry} />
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
              edited.current = true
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
              maxLength={2048}
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="none"
              onChange={(e) => {
                setRoomId(e.target.value)
                setError('')
              }}
              placeholder="Paste an invite link or room code"
            />
            {joining && (
              <button type="submit" disabled={pending}>
                {busy === 'join' ? 'Joining…' : 'Join'} <ArrowRight size={16} />
              </button>
            )}
          </div>
        </div>
        {!joining && (
          <details className="room-options">
            <summary>
              Room options · {persistent ? 'Persistent' : 'Temporary'}
            </summary>
            <label>
              Room name
              <input
                placeholder="Afterhours"
                value={name}
                maxLength={60}
                onChange={(e) => rename(e.target.value)}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={persistent}
                onChange={(e) => keep(e.target.checked)}
              />
              Persistent room
            </label>
            <small>
              {persistent
                ? 'Keep membership, queue and media history between sessions.'
                : 'Closes when everyone leaves or after 12 hours.'}
            </small>
            <Permissions value={grants} change={change} />
          </details>
        )}
        <details className="room-options">
          <summary>Browser profile</summary>
          <p>
            Your name is saved with your anonymous session. Clearing browser
            data or switching devices may permanently lose access to your rooms.
          </p>
          <button
            type="button"
            className="text-button"
            disabled={!canJoin}
            onClick={() =>
              socket
                ?.timeout(8000)
                .emit('profile', username.trim(), (err, res) => {
                  if (err || !res?.ok)
                    return notify('Unable to save your name. Try reconnecting.')
                  localStorage.setItem('afterhours.username', username.trim())
                  update(res.value)
                  notify('Display name saved.')
                })
            }
          >
            Save display name
          </button>
        </details>
        {notice && <small role="status">{notice}</small>}
        {!!profile?.rooms.length && (
          <details
            className="room-options"
            open={profile.rooms.some((r) => r.saved)}
          >
            <summary>Saved and recent rooms ({profile.rooms.length})</summary>
            {profile.rooms.map((r) => (
              <button
                key={r.roomId}
                type="button"
                disabled={!canJoin}
                className="room-visit"
                onClick={() => join(r.roomId)}
              >
                <strong>{r.name}</strong>
                <small>
                  {r.saved ? 'Saved' : 'Recent'} ·{' '}
                  {r.persistent ? 'Persistent' : 'Temporary'} ·{' '}
                  {new Date(r.activity).toLocaleDateString()}
                </small>
              </button>
            ))}
          </details>
        )}
        {lastRoom && (
          <section
            className="last-room"
            aria-label="Continue where you left off"
          >
            <strong>Continue where you left off</strong>
            <code>{shortInvite(lastRoom).slice(3)}</code>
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
