import {
  profileSchema,
  type RoomCreateInput,
  roomSnapshotSchema,
  type RoomSnapshot,
} from '@afterhours/contracts'
import { supabaseAdmin } from './supabase.js'

async function call(
  name: string,
  args: Record<string, unknown>,
): Promise<RoomSnapshot> {
  const { data, error } = await supabaseAdmin.rpc(name, args)
  if (error)
    throw new RoomServiceError(
      error.code ?? 'ROOM_OPERATION_FAILED',
      error.message,
    )
  const snapshot = roomSnapshotSchema.safeParse(data)
  if (
    !snapshot.success ||
    (args.p_room_id && args.p_room_id !== snapshot.data.roomId)
  )
    throw new RoomServiceError(
      'ROOM_OPERATION_FAILED',
      'Unexpected room response',
    )
  return snapshot.data
}
export class RoomServiceError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message)
  }
}
// Order lease mutations across sockets. In particular a slow disconnect
// must finish before a returning tab renews the same membership.
const mutations = new Map<string, Promise<void>>()
function mutate(roomId: string, name: string, args: Record<string, unknown>) {
  const previous = mutations.get(roomId) ?? Promise.resolve()
  const operation = previous.then(() => call(name, args))
  const done = operation.then(
    () => {},
    () => {},
  )
  mutations.set(roomId, done)
  void done.then(() => {
    if (mutations.get(roomId) === done) mutations.delete(roomId)
  })
  return operation
}

export const roomManagement = {
  async profile(p_user_id: string, p_username: string | null) {
    const { data, error } = await supabaseAdmin.rpc('my_profile', {
      p_user_id,
      p_username,
    })
    if (error) throw error
    return profileSchema.parse(data)
  },
  async manage(
    p_user_id: string,
    p_room_id: string,
    p_input: object,
  ): Promise<unknown> {
    const { data, error } = await supabaseAdmin.rpc('manage_room', {
      p_user_id,
      p_room_id,
      p_input,
    })
    if (error) throw new RoomServiceError(error.code, error.message)
    return data
  },
  create(userId: string, input: RoomCreateInput) {
    return call('visit_room', {
      p_user_id: userId,
      p_input: input,
      p_room_id: null,
    })
  },
  join(userId: string, username: string, roomId: string, invite?: string) {
    return mutate(roomId, 'visit_room', {
      p_user_id: userId,
      p_input: { username, invite },
      p_room_id: roomId,
    })
  },
  leave(userId: string, roomId: string) {
    return mutate(roomId, 'leave_room', {
      p_user_id: userId,
      p_room_id: roomId,
    })
  },
  renew(userId: string, roomId: string) {
    return mutate(roomId, 'renew_membership', {
      p_user_id: userId,
      p_room_id: roomId,
    })
  },
  disconnect(userId: string, roomId: string) {
    return mutate(roomId, 'disconnect_member', {
      p_user_id: userId,
      p_room_id: roomId,
    })
  },
  async snapshot(roomId: string) {
    return call('get_room_snapshot', { p_room_id: roomId })
  },
}
