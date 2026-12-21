import type { RoomSnapshot } from '@afterhours/contracts'
import type { RoomSocket } from '../../lib/room-socket'
import { useEffect, useState } from 'react'
import { Copy, Share2 } from 'lucide-react'
import { shortInvite } from '../../lib/invite'
import { Panel } from './Commands'

export default function Invitation({
  roomId,
  room,
  socket,
  close,
}: {
  roomId: string
  room: RoomSnapshot
  socket: RoomSocket | null
  close: () => void
}) {
  const [token, set] = useState('')
  useEffect(() => {
    if (!room.locked || !socket) return
    let live = true
    set('')
    socket
      .timeout(6000)
      .emit(
        'room:settings',
        { action: 'invite', roomId, version: room.version ?? 0 },
        (err, r) => {
          if (!live) return
          if (err || !r?.ok || !r.value.invite)
            setFeedback('Invite unavailable. Check your access and try again.')
          else set(r.value.invite)
        },
      )
    return () => {
      live = false
    }
  }, [room.locked, room.version, roomId, socket])
  const url =
    location.origin + shortInvite(roomId) + (token ? '#invite=' + token : '')
  const [feedback, setFeedback] = useState('')
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setFeedback(text === url ? 'Invitation link copied.' : 'Room ID copied.')
    } catch {
      setFeedback('Clipboard unavailable. Select the text above to copy it.')
    }
  }
  async function share() {
    try {
      await navigator.share({ title: 'Afterhours', url })
      setFeedback('Invitation shared.')
    } catch (error) {
      setFeedback(
        error instanceof DOMException && error.name === 'AbortError'
          ? ''
          : 'Could not share. Copy the link instead.',
      )
    }
  }
  return (
    <Panel title="Invite to room" close={close}>
      {room.locked && !token ? (
        <p>{feedback || 'Loading invitation…'}</p>
      ) : (
        <>
          <p>Anyone with this link can join while a seat is free.</p>
          <div className="invite-field">
            <small>Private invitation</small>
            <code>{url}</code>
          </div>
          <button className="button full" onClick={() => copy(url)}>
            <Copy size={15} />
            Copy invitation link
          </button>
          <div className="invite-field">
            <small>
              {room.locked ? 'Room ID · existing members only' : 'Room ID'}
            </small>
            <code>{roomId}</code>
          </div>
          <div className="panel-actions">
            <button
              className="button secondary-button"
              onClick={() => copy(roomId)}
            >
              Copy room ID
            </button>
            {typeof navigator.share === 'function' && (
              <button className="button secondary-button" onClick={share}>
                <Share2 size={15} />
                Share
              </button>
            )}
          </div>
          <p role="status">{feedback}</p>
        </>
      )}
    </Panel>
  )
}
