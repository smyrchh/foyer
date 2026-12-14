import { useCallback, useEffect, useRef, useState } from 'react'
import type { RoomSocket } from '../../lib/room-socket'

// The server echoes clientSentAt. Correlate the manual request independently
// of periodic snapshots and never turn a local resync into a room command.
export function useManualSync(socket: RoomSocket, roomId: string) {
  const ticket = useRef<number | null>(null)
  const [awaitingDecoder, setAwaitingDecoder] = useState(false)
  const timer = useRef<number>()
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(false)
  const finish = useCallback((message: string) => {
    if (ticket.current === null) return
    ticket.current = null
    window.clearTimeout(timer.current)
    setFeedback(message)
    setBusy(false)
    setAwaitingDecoder(false)
  }, [])
  const accepted = useCallback(
    (stamp: number) => {
      if (ticket.current !== stamp) return
      setFeedback('Room updated. Waiting for local playback…')
      setAwaitingDecoder(true)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(
        () =>
          finish(
            'Playback has not caught up. Check your file or reload the local video.',
          ),
        10000,
      )
    },
    [finish],
  )
  const lastSent = useRef(0)
  // Keep stamps unique even if visibility and a button click coincide.
  const sendSnapshot = useCallback(() => {
    const clientSentAt = Math.max(Date.now(), lastSent.current + 1)
    lastSent.current = clientSentAt
    socket.emit('playback:sync', { roomId, clientSentAt })
    return clientSentAt
  }, [socket, roomId])
  const request = () => {
    if (ticket.current !== null || !socket.connected) return
    ticket.current = sendSnapshot()
    setBusy(true)
    setFeedback('Checking the room…')
    timer.current = window.setTimeout(
      () => finish('No current room response. Try again.'),
      8000,
    )
  }
  useEffect(() => {
    setBusy(false)
    setAwaitingDecoder(false)
    setFeedback('')
    const cancel = () =>
      finish('Connection lost. Try again after reconnecting.')
    socket.on('disconnect', cancel)
    return () => {
      socket.off('disconnect', cancel)
      window.clearTimeout(timer.current)
      ticket.current = null
    }
  }, [socket, finish])
  return {
    feedback,
    busy,
    request,
    accepted,
    finish,
    awaitingDecoder,
    sendSnapshot,
  }
}
