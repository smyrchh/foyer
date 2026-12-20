# What survives a process restart

The [five migrations](../../supabase/migrations) are the source of truth. Read replacement functions in timestamp order. The browser uses Supabase directly for anonymous authentication. The server invokes authorized functions via its own credential.

```mermaid
erDiagram
  AUTH_USERS ||--o{ ROOMS : hosts
  AUTH_USERS ||--o{ ROOM_MEMBERS : joins
  ROOMS ||--o{ ROOM_MEMBERS : contains
  ROOMS ||--o| PLAYBACK_SNAPSHOTS : checkpoints
  AUTH_USERS {
    uuid id PK
  }
  ROOMS {
    uuid id PK
    uuid host_user_id FK
    text status
    smallint max_participants
    timestamptz created_at
    timestamptz expires_at
    timestamptz updated_at
  }
  ROOM_MEMBERS {
    uuid room_id PK,FK
    uuid user_id PK,FK
    text username
    boolean is_host
    boolean online
    timestamptz joined_at
    timestamptz lease_expires_at
  }
  PLAYBACK_SNAPSHOTS {
    uuid room_id PK,FK
    bigint version
    jsonb snapshot
    timestamptz saved_at
  }
```

## Transaction boundaries

- [Room schema](../../supabase/migrations/202612070001_room_management.sql) fixes the capacity column at three, restricts status to open, closed or expired and limits usernames to 1–32 characters. The composite primary key prevents duplicate seats. A partial expiry index covers open rooms. An index on room and lease deadline supports pruning. Foreign keys cascade on deletion, including host user deletion, which needs care when pruning anonymous users.
- `create_room` inserts the host and room atomically. [Current room functions](../../supabase/migrations/202612130001_lease_recovery.sql) serialize competing admissions with a row lock. Counting live memberships under the lock enforces capacity. `renew_membership`, `disconnect_member`, `leave_room` and `reconcile_room_host` implement presence and succession. `get_room_snapshot` returns a projection that omits expired leases. Node checks the returned ID, types, capacity and duplicate participants before publishing it.
- [Snapshot schema](../../supabase/migrations/202612110001_playback_recovery.sql) uses a positive version per room. [Loading](../../supabase/migrations/202612110003_snapshot_load_membership.sql) requires current membership. [Saving](../../supabase/migrations/202612110002_snapshot_authorization.sql) locks the open room, checks membership and host authority for host changes, compares the expected version, validates the playback room ID and upserts version + 1. A conflict must never become a success broadcast.
- SQL runs each RPC in a transaction. An entire Socket.IO exchange spans several operations. Ordering in Node complements database locking. Snapshot versions protect persistence, while playback revisions order decoder updates. Presence, file bytes, transfer checkpoints, music queues and subtitle text are outside the recovery JSON.

RLS and grants restrict direct browser access. Definer functions set their search path. Verify role denial and contested joins against [real local Postgres](../../e2e/database.spec.ts). The default fixture only emulates these responses. Room expiration is an access check. Physical row deletion and anonymous account retention are separate operational decisions.
