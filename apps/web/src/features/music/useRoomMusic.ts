import { useCallback, useEffect, useRef, useState } from 'react'
import type { MusicAction, MusicState } from '@afterhours/contracts'
import type { RoomSocket } from '../../lib/room-socket'
import { estimateServerOffset } from '../playback/synchronization'

export function useRoomMusic(
  socket: RoomSocket,
  roomId: string,
  connected: boolean,
) {
  const latest = useRef<MusicState | null>(null)
  const [state, setState] = useState<MusicState | null>(null)
  const [error, setError] = useState('')
  const offset = useRef(0)
  const [confirmedSocket, setConfirmedSocket] = useState<RoomSocket | null>(
    null,
  )
  const [confirmedId, setConfirmedId] = useState<string>()
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!connected) {
      setConfirmedSocket(null)
      return
    }
    let alive = true
    const accept = (next: MusicState) => {
      if (!alive || next.roomId !== roomId) return
      const old = latest.current
      if (
        old?.serverSessionId === next.serverSessionId &&
        old.sequence > next.sequence
      )
        return
      latest.current = next
      setState(next)
    }
    const sync = () => {
      if (!socket.connected) return
      const sent = Date.now()
      socket.timeout(4000).emit('music:sync', { roomId }, (err, reply) => {
        if (!alive || err || !reply.ok) return
        offset.current = estimateServerOffset(
          sent,
          reply.value.serverTime,
          Date.now(),
        )
        setConfirmedSocket(socket)
        setConfirmedId(socket.id)
        accept(reply.value.state)
        setTick((n) => n + 1)
      })
    }
    socket.on('music:state', accept)
    socket.on('room:joined', sync)
    sync()
    const timer = window.setInterval(sync, 5000)
    document.addEventListener('visibilitychange', sync)
    return () => {
      alive = false
      clearInterval(timer)
      socket.off('music:state', accept)
      socket.off('room:joined', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [socket, roomId, connected])
  const command = useCallback(
    (action: MusicAction) => {
      const s = latest.current
      if (!s || !socket.connected) return
      setError('')
      socket.timeout(5000).emit(
        'music:command',
        {
          roomId,
          serverSessionId: s.serverSessionId,
          revision: s.revision,
          action,
        },
        (err, reply) => {
          if (err) setError('Music server did not respond.')
          else if (!reply.ok) setError(reply.error.message)
        },
      )
    },
    [roomId, socket],
  )
  return {
    state,
    command,
    error,
    setError,
    offset,
    tick,
    synchronized:
      connected && confirmedSocket === socket && confirmedId === socket.id,
  }
}
