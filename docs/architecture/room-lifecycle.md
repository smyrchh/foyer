# What makes someone a participant?

A display name can change or collide. A socket ID changes on reconnect. The stable key is the Supabase user ID in a verified session. Two independent users need separate browser profiles. An invite is a room locator, so anyone who knows it can attempt admission.

```mermaid
sequenceDiagram
  participant H as Host tab
  participant A as Supabase Auth
  participant S as Socket.IO
  participant D as PostgreSQL
  participant G as Guest tab
  H->>A: Restore session or sign in anonymously
  H->>S: Connect with token
  S->>A: Verify token
  H->>S: room:create with display name
  S->>D: visit_room with verified user ID
  D-->>S: Room and host membership
  S-->>H: Joined snapshot
  H-->>G: Share invite outside the application
  G->>A: Restore or create separate session
  G->>S: Connect with token
  S->>A: Verify token
  G->>S: room:join with ID and name
  S->>D: visit_room under row lock
  alt admitted
    S-->>G: Joined snapshot
    S-->>H: Updated presence
  else full, missing or expired
    S-->>G: Room error
  end
```

[Compact codes](../../apps/web/src/lib/invite.ts) encode all 128 bits in 22 URL-safe characters. Re-encoding rejects noncanonical aliases. A locked invitation also supplies a UUID in the URL fragment. This is sent privately on admission. Never publish a real invitation. The client connects to the configured backend. The last-room shortcut and local rejoin marker cannot grant access.

```mermaid
stateDiagram-v2
  [*] --> Outside
  Outside --> Online: Create or join
  Online --> Online: Renew every 10 s
  Online --> Grace: Last socket lost
  Grace --> Online: Rejoin in time
  Grace --> Outside: Lease expires
  Online --> Outside: Leave or room expires
  Online --> Outside: Renewal loses membership
```

[Room handlers](../../apps/server/src/realtime/rooms.ts) renew a 45-second lease. A detected disconnect shortens the last socket’s remaining lease to at most 20 seconds. A hard crash can leave the original deadline in effect. The same handlers queue changes by authenticated user and then by affected room, including both rooms during a switch. Counting tabs, calling the [membership RPC](../../apps/server/src/services/room-management.ts), detaching a tab and publishing presence run in that order before a competing change proceeds. Only the final tab releases the seat. This coordination lives in one server process.

A room holds three members, including the host. An offline member can still occupy a seat. The [lease migration](../../supabase/migrations/202612130001_lease_recovery.sql) prunes expired memberships during reconciliation and prefers an online successor, then earlier join time and user ID. A host switch changes command permissions. It cannot supply the new host with the original file. Explicit final leave closes a temporary room. Temporary rooms expire 12 hours after creation. Persistent rooms retain visits after lease expiry and require an existing visit or the current invitation. Rotation invalidates the previous invitation. Removing a member removes that visit and rotates the invitation. The owner can transfer ownership without moving the playback seat. Expiration denies access and does not itself erase all stored rows.

A reconnect sends a new join and requests fresh playback state. An expired identity can require a new session. An expired room requires a new invitation and a new offer. A local transfer manifest cannot override either check.
