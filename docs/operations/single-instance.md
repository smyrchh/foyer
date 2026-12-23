# Server instance model

Foyer currently runs as one Render web-service instance. The authenticated
Socket.IO connection is tied to that process, and several short-lived pieces of
coordination state are held in process memory:

- Socket membership and active-room mappings.
- Current presence, transfer leases and signaling bindings.
- Playback and subtitle snapshots while a session is live.
- Music queue state and temporary room coordination.
- In-memory rate-limit windows.

Supabase is durable for anonymous identities, profiles, room records,
memberships, invitations, persistent-room media and queue metadata, and
playback recovery snapshots. It does not make the live Socket.IO connection or
all current session state shared between server processes.

Two instances could therefore disagree about presence, route a room broadcast
to only a subset of participants, accept stale transfer leases, or use
different rate-limit counters. A sticky load balancer alone would not solve
cross-instance room broadcasts or recovery ownership.

## Before horizontal scaling

1. Move Socket.IO room fan-out to a shared adapter (for example, a Redis
   adapter) and verify cross-instance authorization behavior.
2. Store or coordinate presence, leases and rate-limit windows in a shared
   store with expiration and atomic updates.
3. Keep PostgreSQL as the durable authority for room membership and persistent
   state; define a concurrency strategy for playback revisions and room
   mutations.
4. Make recovery and host election safe when two processes race, preferably
   with database revisions/leases rather than process-local locks.
5. Add multi-process integration tests, rolling-deploy tests and observability
   before enabling a second instance.

Do not increase Render instance count until these changes are designed and
tested. A single instance is the correct current tradeoff for the room size
and traffic this project targets.
