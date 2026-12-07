import type { RoomSnapshot } from '@afterhours/contracts'
import { supabaseAdmin } from './supabase.js'

type RpcResult<T> = {
  data: T | null
  error: { message: string; code?: string } | null
}
async function call<T>(
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  const { data, error } = (await supabaseAdmin.rpc(name, args)) as RpcResult<T>
  if (error)
    throw new RoomServiceError(
      error.code ?? 'ROOM_OPERATION_FAILED',
      error.message,
    )
  if (data === null)
    throw new RoomServiceError(
      'ROOM_OPERATION_FAILED',
      'Room operation returned no result',
    )
  return data
}
export class RoomServiceError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message)
  }
}
export const roomManagement = {
  create(userId: string, username: string) {
    return call<RoomSnapshot>('create_room', {
      p_user_id: userId,
      p_username: username,
    })
  },
  join(userId: string, username: string, roomId: string) {
    return call<RoomSnapshot>('join_room', {
      p_user_id: userId,
      p_username: username,
      p_room_id: roomId,
    })
  },
  leave(userId: string, roomId: string) {
    return call<RoomSnapshot>('leave_room', {
      p_user_id: userId,
      p_room_id: roomId,
    })
  },
  renew(userId: string, roomId: string) {
    return call<RoomSnapshot>('renew_membership', {
      p_user_id: userId,
      p_room_id: roomId,
    })
  },
  disconnect(userId: string, roomId: string) {
    return call<RoomSnapshot>('disconnect_member', {
      p_user_id: userId,
      p_room_id: roomId,
    })
  },
  async snapshot(roomId: string) {
    return call<RoomSnapshot>('get_room_snapshot', { p_room_id: roomId })
  },
}
