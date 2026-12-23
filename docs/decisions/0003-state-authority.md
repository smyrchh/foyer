# ADR 0003 — Room state authority and synchronization

- **Status:** Accepted; lifecycle policies partly unresolved

## Context

Room commands must be authorized, ordered, and synchronized. PostgreSQL persistence, live process state, and browser rendering have distinct purposes.

## Options considered

- Browser clients as peers that accept each other's state.
- Supabase Realtime as the canonical room state authority.
- Node.js server as live authority, PostgreSQL snapshots for recovery, browser state as a rendered projection.

## Decision

Node.js owns host authorization, accepted room commands, and canonical live playback state. It assigns per-room revisions and server timestamps. PostgreSQL stores recovery snapshots. Clients render server state and do not authorize or originate canonical revision/timestamp values. Socket.IO is the only live room channel.

## Positive consequences

- One trusted place applies and orders commands.
- Revisions allow clients to reject stale state.
- Persistence and live synchronization have clear ownership.

## Negative consequences

- A backend restart loses unsnapshotted in-memory state.
- Availability and recovery depend on the separate server and its snapshot process.
- Conflict, reconciliation, and restart details require explicit implementation policy.

## Conditions for reconsidering

Reconsider if measured availability, room scale, or synchronization requirements exceed the single authoritative service design. Do not add distributed state infrastructure without demonstrated need.

## Unresolved policies

Reconnect grace, host transfer, command conflict handling, snapshot cadence, recovery of stale snapshots, room availability during restart, and exact late-join handshake remain undecided.

## Current implementation note

Local playback metadata, readiness, and playback state currently live only in Node.js memory. The approved PostgreSQL recovery-snapshot owner is not yet used for playback; a backend restart therefore clears the current media session.

## Related decision

[ADR 0007](0007-peer-file-transfers.md) gives the receiver authority over which verified blocks it holds. The sender can report an acknowledged total. Neither side can advance the playback clock or change room membership through a transfer message.
