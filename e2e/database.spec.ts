import { test, expect } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { RoomSnapshot } from '@afterhours/contracts'

// Only selected by the real-Supabase configuration; never runs against the HTTP double.
test('PostgreSQL atomically limits concurrent joins and denies direct client access', async () => {
  const url = process.env.E2E_SUPABASE_URL!
  const options = { auth: { persistSession: false, autoRefreshToken: false } }
  const admin = createClient(url, process.env.E2E_SUPABASE_SECRET_KEY!, options)
  const publicClient = createClient(
    url,
    process.env.E2E_SUPABASE_PUBLISHABLE_KEY!,
    options,
  )
  const ids: string[] = []
  const clients: SupabaseClient[] = []
  try {
    for (let index = 0; index < 5; index++) {
      const client = createClient(
        url,
        process.env.E2E_SUPABASE_PUBLISHABLE_KEY!,
        options,
      )
      const { data, error } = await client.auth.signInAnonymously()
      expect(error).toBeNull()
      ids.push(data.user!.id)
      clients.push(client)
    }
    const created = await admin.rpc('create_room', {
      p_user_id: ids[0],
      p_username: 'Database host',
    })
    expect(created.error).toBeNull()
    const room = created.data as RoomSnapshot
    const joins = await Promise.all(
      ids.slice(1).map((id, index) =>
        admin.rpc('join_room', {
          p_room_id: room.roomId,
          p_user_id: id,
          p_username: `Concurrent ${index}`,
        }),
      ),
    )
    expect(joins.filter((reply) => !reply.error)).toHaveLength(2)
    expect(
      joins.filter((reply) => reply.error).map((reply) => reply.error!.message),
    ).toEqual(['ROOM_FULL', 'ROOM_FULL'])
    const snapshot = await admin.rpc('get_room_snapshot', {
      p_room_id: room.roomId,
    })
    expect(snapshot.error).toBeNull()
    expect((snapshot.data as RoomSnapshot).participants).toHaveLength(3)
    for (const client of [publicClient, clients[0]]) {
      for (const table of ['rooms', 'room_members']) {
        const read = await client.from(table).select('*')
        expect(read.error?.code).toBe('42501')
      }
      const forbidden = await client.rpc('get_room_snapshot', {
        p_room_id: room.roomId,
      })
      expect(forbidden.error?.code).toBe('42501')
      const spoof = await client.rpc('join_room', {
        p_room_id: room.roomId,
        p_user_id: ids[0],
        p_username: 'Spoof',
      })
      expect(spoof.error?.code).toBe('42501')
    }
  } finally {
    // Only identities created by this test. Deleting the host cascades its test room.
    for (const id of ids) {
      const removed = await admin.auth.admin.deleteUser(id)
      expect(removed.error).toBeNull()
    }
  }
})

test('expired disconnect lease releases the host seat and explicit last leave closes the room', async () => {
  const url = process.env.E2E_SUPABASE_URL!
  const options = { auth: { persistSession: false, autoRefreshToken: false } }
  const admin = createClient(url, process.env.E2E_SUPABASE_SECRET_KEY!, options)
  const ids: string[] = []
  try {
    for (let i = 0; i < 3; i++) {
      const client = createClient(
        url,
        process.env.E2E_SUPABASE_PUBLISHABLE_KEY!,
        options,
      )
      const { data, error } = await client.auth.signInAnonymously()
      expect(error).toBeNull()
      ids.push(data.user!.id)
    }
    const created = await admin.rpc('create_room', {
      p_user_id: ids[0],
      p_username: 'Lease host',
    })
    expect(created.error).toBeNull()
    const roomId = (created.data as RoomSnapshot).roomId
    const joined = await admin.rpc('join_room', {
      p_room_id: roomId,
      p_user_id: ids[1],
      p_username: 'Successor',
    })
    expect(joined.error).toBeNull()
    const disconnected = await admin.rpc('disconnect_member', {
      p_room_id: roomId,
      p_user_id: ids[0],
    })
    expect(disconnected.error).toBeNull()
    expect(
      (disconnected.data as RoomSnapshot).participants.find(
        (p) => p.userId === ids[0],
      )?.online,
    ).toBe(false)
    // Wait for the actual 20-second database lease; no clock or SQL state manipulation.
    await expect
      .poll(
        async () => {
          const snapshot = await admin.rpc('get_room_snapshot', {
            p_room_id: roomId,
          })
          expect(snapshot.error).toBeNull()
          return (snapshot.data as RoomSnapshot).participants.some(
            (p) => p.userId === ids[0],
          )
        },
        { timeout: 30_000, intervals: [1000] },
      )
      .toBe(false)
    const late = await admin.rpc('join_room', {
      p_room_id: roomId,
      p_user_id: ids[2],
      p_username: 'Late',
    })
    expect(late.error).toBeNull()
    expect((late.data as RoomSnapshot).hostUserId).toBe(ids[1])
    expect((late.data as RoomSnapshot).participants).toHaveLength(2)
    const transfer = await admin.rpc('leave_room', {
      p_room_id: roomId,
      p_user_id: ids[1],
    })
    expect(transfer.error).toBeNull()
    expect((transfer.data as RoomSnapshot).hostUserId).toBe(ids[2])
    const closed = await admin.rpc('leave_room', {
      p_room_id: roomId,
      p_user_id: ids[2],
    })
    expect(closed.error).toBeNull()
    expect(closed.data).toMatchObject({ status: 'closed', participants: [] })
  } finally {
    for (const id of ids) {
      const removed = await admin.auth.admin.deleteUser(id)
      expect(removed.error).toBeNull()
    }
  }
})
