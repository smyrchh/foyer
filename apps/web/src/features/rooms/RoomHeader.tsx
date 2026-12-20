import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Share2, LogOut, Film, Music2, UsersRound } from 'lucide-react'
import type { RoomSnapshot } from '@afterhours/contracts'
import { Panel } from '../../components/ui/Commands'
import Wordmark from '../../components/ui/Wordmark'
import { KeycapButton } from '../../components/ui/KeycapButton'
import Invitation from '../../components/ui/Invitation'
import Transfers from '../transfers/Drawer'

export default function RoomHeader({
  room,
  self,
  listening,
  connected,
  sharing,
  setSharing,
  leave,
}: {
  room: RoomSnapshot
  self?: string
  listening: boolean
  connected: boolean
  sharing: boolean
  setSharing: (open: boolean) => void
  leave: () => void
}) {
  const { roomId } = room
  const [people, setPeople] = useState(false)
  return (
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
        title={connected ? 'Connected' : 'Reconnecting…'}
      >
        {connected ? 'Connected' : 'Reconnecting…'}
      </span>
      <KeycapButton
        className="people-trigger"
        aria-label="People in this room"
        aria-haspopup="dialog"
        onClick={() => setPeople(true)}
      >
        <UsersRound size={16} />
        {room.participants.length}/{room.maxParticipants}
      </KeycapButton>
      {people && (
        <Panel title="People in this room" close={() => setPeople(false)}>
          <ul className="room-roster">
            {room.participants.map((person) => (
              <li key={person.userId}>
                <span aria-hidden="true">{Array.from(person.username)[0]}</span>
                <strong>
                  {person.username}
                  {person.userId === self ? ' (you)' : ''}
                </strong>
                <small>
                  {person.isHost ? 'Host · ' : ''}
                  {person.online && connected ? 'Online' : 'Reconnecting'}
                </small>
              </li>
            ))}
          </ul>
          <p>
            The host controls the film. Everyone can invite someone or offer a
            file.
          </p>
        </Panel>
      )}
      <Transfers />
      <KeycapButton
        className="button secondary-button"
        onClick={() => setSharing(true)}
      >
        <Share2 size={15} /> Invite
      </KeycapButton>
      {sharing && (
        <Invitation roomId={roomId} close={() => setSharing(false)} />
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
  )
}
