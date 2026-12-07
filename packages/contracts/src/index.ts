import { z } from 'zod'
export const roomIdSchema = z.string().uuid()
export const usernameSchema = z.string().trim().min(1).max(32)
export type RoomId = z.infer<typeof roomIdSchema>
export type Username = z.infer<typeof usernameSchema>

export const roomCreateSchema = z.object({ username: usernameSchema })
export const roomJoinSchema = z.object({
  roomId: roomIdSchema,
  username: usernameSchema,
})
export const roomLeaveSchema = z.object({ roomId: roomIdSchema })
export const roomSyncSchema = z.object({ roomId: roomIdSchema })
export type RoomCreateInput = z.infer<typeof roomCreateSchema>
export type RoomJoinInput = z.infer<typeof roomJoinSchema>
export type RoomSnapshot = {
  roomId: RoomId
  hostUserId: string
  participants: Array<{
    userId: string
    username: string
    isHost: boolean
    online: boolean
  }>
  maxParticipants: 3
  status: 'open' | 'closed' | 'expired'
}
export type RoomAck =
  | { ok: true; room: RoomSnapshot }
  | { ok: false; error: { code: string; message: string } }
export interface ClientToServerEvents {
  'room:create': (
    input: RoomCreateInput,
    ack: (result: RoomAck) => void,
  ) => void
  'room:join': (input: RoomJoinInput, ack: (result: RoomAck) => void) => void
  'room:leave': (
    input: z.infer<typeof roomLeaveSchema>,
    ack: (result: RoomAck) => void,
  ) => void
  'room:sync': (
    input: z.infer<typeof roomSyncSchema>,
    ack: (result: RoomAck) => void,
  ) => void
}
export interface ServerToClientEvents {
  'room:created': (room: RoomSnapshot) => void
  'room:joined': (room: RoomSnapshot) => void
  'room:state': (room: RoomSnapshot) => void
  'room:presence': (room: RoomSnapshot) => void
  'room:error': (error: { code: string; message: string }) => void
}
