import { io, type Socket } from 'socket.io-client'
import type {
  ClientToServerEvents,
  ServerToClientEvents,
} from '@afterhours/contracts'

export type RoomSocket = Socket<ServerToClientEvents, ClientToServerEvents>
export function connectRoomSocket(token: string): RoomSocket {
  const socketUrl =
    import.meta.env.VITE_SOCKET_URL ||
    import.meta.env.VITE_API_BASE_URL ||
    (import.meta.env.DEV ? 'http://localhost:3001' : undefined)
  return io(socketUrl, {
    auth: { token },
    autoConnect: false,
    reconnection: true,
  })
}
