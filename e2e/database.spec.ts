import { test, expect } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { RoomSnapshot } from '@foyer/contracts'

test('durable snapshots reject concurrent and stale saves and expired rooms', async () => {
  const options = { auth: { persistSession: false, autoRefreshToken: false } }
  const admin = createClient(
    process.env.E2E_SUPABASE_URL!,
    process.env.E2E_SUPABASE_SECRET_KEY!,
    options,
  )
  const client = createClient(
    process.env.E2E_SUPABASE_URL!,
    process.env.E2E_SUPABASE_PUBLISHABLE_KEY!,
    options,
  )
  const signed = await client.auth.signInAnonymously()
  expect(signed.error).toBeNull()
  const id = signed.data.user!.id
  try {
    const created = await admin.rpc('create_room', {
      p_user_id: id,
      p_username: 'Snapshot host',
    })
    expect(created.error).toBeNull()
    const roomId = (created.data as RoomSnapshot).roomId
    const snapshot = {
      media: null,
      playback: {
        roomId,
        mediaId: null,
        positionSeconds: 0,
        isPlaying: false,
        playbackRate: 1,
        revision: 0,
        updatedAt: Date.now(),
      },
      subtitle: { mediaId: null, subtitle: null, revision: 0 },
    }
    const args = {
      p_room_id: roomId,
      p_version: 0,
      p_snapshot: snapshot,
      p_user_id: id,
      p_host_command: true,
    }
    const replies = await Promise.all([
      admin.rpc('save_playback_snapshot', args),
      admin.rpc('save_playback_snapshot', args),
    ])
    expect(replies.filter((r) => !r.error)).toHaveLength(1)
    expect(replies.find((r) => r.error)?.error?.message).toBe('STALE_SNAPSHOT')
    expect(
      (await admin.rpc('save_playback_snapshot', args)).error?.message,
    ).toBe('STALE_SNAPSHOT')
    const recovered = await admin.rpc('load_playback_snapshot', {
      p_room_id: roomId,
      p_user_id: id,
    })
    expect(recovered.error).toBeNull()
    expect(recovered.data).toMatchObject({ version: 1, snapshot })
    expect(
      (await client.from('playback_snapshots').select('*')).error?.code,
    ).toBe('42501')
    expect(
      (
        await client.rpc('load_playback_snapshot', {
          p_room_id: roomId,
          p_user_id: id,
        })
      ).error?.code,
    ).toBe('42501')
    expect(
      (
        await admin.rpc('load_playback_snapshot', {
          p_room_id: roomId,
          p_user_id: '00000000-0000-4000-8000-000000000099',
        })
      ).error?.message,
    ).toBe('NOT_IN_ROOM')
    expect(
      (
        await admin
          .from('rooms')
          .update({ expires_at: new Date(Date.now() - 1000).toISOString() })
          .eq('id', roomId)
      ).error,
    ).toBeNull()
    expect(
      (await admin.rpc('get_room_snapshot', { p_room_id: roomId })).data.status,
    ).toBe('expired')
    expect(
      (
        await admin.rpc('renew_membership', {
          p_room_id: roomId,
          p_user_id: id,
        })
      ).error?.message,
    ).toBe('ROOM_EXPIRED')
    expect(
      (
        await admin.rpc('load_playback_snapshot', {
          p_room_id: roomId,
          p_user_id: id,
        })
      ).error?.message,
    ).toBe('ROOM_EXPIRED')
    expect(
      (await admin.rpc('save_playback_snapshot', { ...args, p_version: 1 }))
        .error?.message,
    ).toBe('ROOM_EXPIRED')
  } finally {
    expect((await admin.auth.admin.deleteUser(id)).error).toBeNull()
  }
})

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
    const renewed = await admin.rpc('renew_membership', {
      p_room_id: roomId,
      p_user_id: ids[1],
    })
    expect(renewed.data).toMatchObject({
      hostUserId: ids[1],
      participants: [{ isHost: true }],
    })
    // Expired leases cannot be revived by a late heartbeat.
    expect(
      (
        await admin.rpc('renew_membership', {
          p_room_id: roomId,
          p_user_id: ids[0],
        })
      ).error?.message,
    ).toBe('MEMBERSHIP_NOT_FOUND')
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
    // A cold start longer than all leases must still leave one live host.
    const expired = await admin
      .from('room_members')
      .update({ lease_expires_at: new Date(Date.now() - 1000).toISOString() })
      .eq('room_id', roomId)
    expect(expired.error).toBeNull()
    const restored = await admin.rpc('join_room', {
      p_room_id: roomId,
      p_user_id: ids[2],
      p_username: 'Restored',
    })
    expect(restored.data).toMatchObject({
      hostUserId: ids[2],
      participants: [{ isHost: true }],
    })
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

test('manual rejoin removes an expired local invitation and explains the rejection', async ({
  page,
}) => {
  await page.goto('/')
  await page.getByLabel('Your name').fill('Returning host')
  await page.getByRole('button', { name: 'Create room' }).click()
  await expect(page.getByRole('button', { name: 'Leave room' })).toBeVisible()
  const id = page.url().split('/').pop()!
  await page.goto('/')
  const admin = createClient(
    process.env.E2E_SUPABASE_URL!,
    process.env.E2E_SUPABASE_SECRET_KEY!,
    {
      auth: { persistSession: false, autoRefreshToken: false },
    },
  )
  const expired = await admin
    .from('rooms')
    .update({ expires_at: new Date(Date.now() - 1000).toISOString() })
    .eq('id', id)
  expect(expired.error).toBeNull()
  await page.getByRole('button', { name: 'Rejoin room' }).click()
  await expect(page.getByRole('alert')).toContainText('expired')
  await expect(page.getByRole('button', { name: 'Rejoin room' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Create room' })).toBeEnabled()
})
