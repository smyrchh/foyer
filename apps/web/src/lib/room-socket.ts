import { io, type Socket } from 'socket.io-client'
import type {
  ClientToServerEvents,
  ServerToClientEvents,
} from '@afterhours/contracts'

export type RoomSocket = Socket<ServerToClientEvents, ClientToServerEvents>
export function connectRoomSocket(token: string): RoomSocket {
  return io(import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:3001', {
    auth: { token },
    autoConnect: false,
    reconnection: true,
  })
}
