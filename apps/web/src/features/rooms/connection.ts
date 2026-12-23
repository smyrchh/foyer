import { useEffect, useRef, useState } from 'react'
import type { RoomAck, ClientToServerEvents } from '@foyer/contracts'
import type { RoomSocket } from '../../lib/room-socket'
import { isUnavailable } from '../../lib/invite'

export const socketRateLimitRetryMs = 60_000
export const socketRateLimitMessage =
  'Connection is rate-limited. Foyer will reconnect in about a minute; retry your room action after that.'

export function scheduleRateLimitReconnect(
  socket: RoomSocket,
  onRetry: () => void = () => undefined,
) {
  return window.setTimeout(() => {
    onRetry()
    if (!socket.connected) socket.connect()
  }, socketRateLimitRetryMs)
}

export function useIdentity(enabled: boolean) {
  const [identity, setIdentity] = useState<{
    userId: string
    token: string
  } | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    if (!enabled) return
    let alive = true
    let unsubscribe: (() => void) | undefined
    import('../../lib/auth')
      .then(async ({ getOrCreateSession, supabase }) => {
        if (!alive) return
        const listener = supabase?.auth.onAuthStateChange((event, session) => {
          if (!alive) return
          if (session)
            setIdentity({
              userId: session.user.id,
              token: session.access_token,
            })
          else if (event === 'SIGNED_OUT') {
            setIdentity(null)
            setError(
              'Your session expired. Refresh to sign in again. A new anonymous session cannot recover previous memberships.',
            )
          }
        })
        unsubscribe = () => listener?.data.subscription.unsubscribe()
        const session = await getOrCreateSession()
        if (alive)
          setIdentity({ userId: session.user.id, token: session.access_token })
      })
      .catch((cause: unknown) => {
        if (alive)
          setError(
            cause instanceof Error ? cause.message : 'Authentication failed.',
          )
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
      unsubscribe?.()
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
      if (error.message === 'RATE_LIMITED') {
        finish(socketRateLimitMessage)
        return
      }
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

export function useEntryConnection(socket: RoomSocket | null, id = '') {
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

export function entryError(error: { code: string; message: string }) {
  if (isUnavailable(error.code))
    return error.message + ' Ask for a new invite or create a room.'
  if (error.code === 'ROOM_FULL')
    return error.message + ' Try again when someone leaves.'
  return error.message
}

type Operation = 'room:create' | 'room:join' | 'room:leave'
type Request = {
  [K in Operation]: [event: K, input: Parameters<ClientToServerEvents[K]>[0]]
}[Operation]

export function getAck(
  socket: RoomSocket,
  ...[event, input]: Request
): Promise<RoomAck> {
  return new Promise((resolve) => {
    const ack = (error: Error | null, result: RoomAck) =>
      resolve(
        error
          ? {
              ok: false,
              error: {
                code: 'SERVER_UNAVAILABLE',
                message: 'The room server did not respond. Try again.',
              },
            }
          : result,
      )
    const target = socket.timeout(8000)
    switch (event) {
      case 'room:create':
        target.emit(event, input, ack)
        break
      case 'room:join':
        target.emit(event, input, ack)
        break
      case 'room:leave':
        target.emit(event, input, ack)
        break
    }
  })
}
