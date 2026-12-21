import { useState, useEffect } from 'react'
import {
  can,
  type Members,
  rights,
  collaborative,
  everyone,
  legacy,
  type Right,
  type RoomSnapshot,
  type Settings,
} from '@afterhours/contracts'
import { Panel } from '../../components/ui/Commands'
import type { RoomSocket } from '../../lib/room-socket'
import { forgetRoom } from '../../lib/invite'

export function Permissions({
  value,
  change,
}: {
  value: Right[]
  change: (rights: Right[]) => void
}) {
  const [preset, set] = useState(() =>
    JSON.stringify(value) === JSON.stringify(legacy)
      ? 'classic'
      : JSON.stringify(value) === JSON.stringify(everyone)
        ? 'all'
        : JSON.stringify(value) === JSON.stringify(collaborative)
          ? 'host'
          : 'custom',
  )
  return (
    <>
      <label>
        Playback permissions
        <select
          value={preset}
          onChange={(e) => {
            const mode = e.target.value
            set(mode)
            if (mode !== 'custom')
              change(
                mode === 'host'
                  ? collaborative
                  : mode === 'all'
                    ? everyone
                    : legacy,
              )
          }}
        >
          <option value="classic">Host video · shared music</option>
          <option value="host">Host-controlled playback</option>
          <option value="all">Everyone controls playback</option>
          <option value="custom">Custom permissions</option>
        </select>
      </label>
      {preset === 'custom' && (
        <fieldset>
          <legend>Allow other members to</legend>
          {(Object.keys(rights) as Right[]).map((key) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={value.includes(key)}
                onChange={(e) =>
                  change(
                    e.target.checked
                      ? [...value, key]
                      : value.filter((v) => v !== key),
                  )
                }
              />
              {rights[key]}
            </label>
          ))}
        </fieldset>
      )}
    </>
  )
}
export function RoomSettings({
  room,
  socket,
  self,
  close,
}: {
  room: RoomSnapshot
  socket: RoomSocket
  self: string
  close: () => void
}) {
  const [name, rename] = useState(room.name ?? 'Afterhours')
  const [grants, change] = useState(room.grants ?? legacy)
  const [policy, set] = useState(room.policy ?? 'together')
  const [message, notify] = useState('')
  const [pending, busy] = useState(false)
  const [version] = useState(room.version ?? 0)
  const owner = (room.ownerId ?? room.hostUserId) === self
  const edit = can(room, self, 'settings')
  const { roomId } = room
  const [members, show] = useState<Members>([])
  const manage = can(room, self, 'manage')
  useEffect(() => {
    if (!manage || !room.persistent) return
    let live = true
    socket
      .timeout(6000)
      .emit(
        'room:settings',
        { action: 'members', roomId, version },
        (err, r) => {
          if (!live) return
          if (!err && r?.ok && r.value.members) show(r.value.members)
          else notify('Offline members unavailable. Reopen settings to retry.')
        },
      )
    return () => {
      live = false
    }
  }, [manage, room.persistent, roomId, socket, version])
  const roster = [
    ...room.participants,
    ...members.filter(
      (m) => !room.participants.some((p) => p.userId === m.userId),
    ),
  ]
  function apply(command: Settings, confirmText?: string) {
    if (pending || !socket.connected || (confirmText && !confirm(confirmText)))
      return
    busy(true)
    socket.timeout(8000).emit('room:settings', command, (err, response) => {
      busy(false)
      if (err || !response?.ok) {
        notify('Unable to save. Reopen settings and check your access.')
        return
      }
      if (command.action === 'delete' || command.action === 'quit') {
        forgetRoom(roomId)
        location.assign('/')
      } else if (command.action === 'save' || command.action === 'unsave')
        notify(
          command.action === 'save'
            ? 'Room saved.'
            : 'Removed from saved rooms.',
        )
      else close()
    })
  }
  const base = { roomId, version }
  return (
    <Panel title="Room settings" close={close}>
      <div className="room-options">
        <strong>
          {room.name} · {room.persistent ? 'Persistent' : 'Temporary'}
        </strong>
        <small>
          {owner
            ? 'You manage this room.'
            : 'Owner access is required to change permissions.'}{' '}
          {room.persistent
            ? 'Leaving the session keeps membership and history.'
            : 'Closes when everyone leaves or after 12 hours.'}
        </small>
        <fieldset disabled={pending || !socket.connected}>
          {edit && (
            <>
              <label>
                Room name
                <input
                  maxLength={60}
                  value={name}
                  onChange={(e) => rename(e.target.value)}
                />
              </label>
              <label>
                When a viewer buffers
                <select
                  value={policy}
                  onChange={(e) =>
                    set(
                      e.target.value === 'independent'
                        ? 'independent'
                        : 'together',
                    )
                  }
                >
                  <option value="together">Watch together</option>
                  <option value="independent">Continue independently</option>
                </select>
              </label>
              {owner && <Permissions value={grants} change={change} />}
              <button
                className="button"
                disabled={!name.trim()}
                onClick={() =>
                  apply({
                    ...base,
                    action: 'update',
                    name,
                    policy,
                    ...(owner ? { grants } : {}),
                  })
                }
              >
                Save changes
              </button>
            </>
          )}
          <div className="transfer-buttons">
            <button onClick={() => apply({ ...base, action: 'save' })}>
              Save room
            </button>
            <button onClick={() => apply({ ...base, action: 'unsave' })}>
              Unsave
            </button>
            {owner && (
              <button
                onClick={() =>
                  apply(
                    { ...base, action: 'rotate' },
                    'Revoke the current link? Existing members keep access.',
                  )
                }
              >
                Revoke invitations
              </button>
            )}
          </div>
          {room.persistent && (
            <details>
              <summary>Room history</summary>
              <p>
                Recent selections and offers. File contents stay on devices.
              </p>
              {room.history?.map((item, i) => (
                <p key={i}>
                  {item.filename} · {Math.round(item.durationSeconds)} s
                </p>
              ))}
              {room.files?.map((f) => (
                <p key={f.hash}>{f.name} · shared</p>
              ))}
              {!room.files?.length && !room.history?.length && (
                <p>No shared media yet.</p>
              )}
              {owner && (
                <button
                  onClick={() =>
                    apply(
                      { ...base, action: 'clearHistory' },
                      'Clear previous selections and offers? Current media and device copies stay intact.',
                    )
                  }
                >
                  Clear history
                </button>
              )}
            </details>
          )}
          {manage &&
            roster
              .filter((p) => p.userId !== self && p.userId !== room.ownerId)
              .map((p) => (
                <div key={p.userId} className="transfer-buttons">
                  <strong>
                    {p.username} {!('online' in p && p.online) && '· Offline'}
                  </strong>
                  {owner && room.persistent && (
                    <button
                      onClick={() =>
                        apply(
                          { ...base, action: 'transfer', target: p.userId },
                          'Transfer permanent ownership to ' + p.username + '?',
                        )
                      }
                    >
                      Make owner
                    </button>
                  )}
                  <button
                    onClick={() =>
                      apply(
                        { ...base, action: 'removeMember', target: p.userId },
                        'Remove ' + p.username + ' and revoke invitations?',
                      )
                    }
                  >
                    Remove member
                  </button>
                </div>
              ))}
          {owner ? (
            <button
              className="text-button"
              onClick={() =>
                apply(
                  { ...base, action: 'delete' },
                  'Delete this room and its history for everyone? Local downloads stay on each device.',
                )
              }
            >
              Delete room
            </button>
          ) : (
            room.persistent && (
              <button
                onClick={() =>
                  apply(
                    { ...base, action: 'quit' },
                    'End membership? You will need another invitation.',
                  )
                }
              >
                Leave permanently
              </button>
            )
          )}
        </fieldset>
        <p role="status">{message}</p>
      </div>
    </Panel>
  )
}
