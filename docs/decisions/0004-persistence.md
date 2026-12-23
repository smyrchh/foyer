# ADR 0004 — Persistence and room lifecycle

- **Status:** Accepted for storage ownership; lifecycle policies unresolved

## Context

The app needs minimal durable room data while respecting its small-group and low-infrastructure goals. Chat is ephemeral initially; local media belongs to each participant's device.

## Options considered

- Persist all room events, chat, and media centrally.
- Persist room metadata and recovery snapshots in PostgreSQL, with live state in Node.js memory.
- Keep all state only in the live server process.

## Decision

PostgreSQL owns persistent room metadata and recovery snapshots. Node.js owns canonical live state. Initial chat is ephemeral. Local media remains on participants' devices and is not uploaded. Schema, retention, expiration, cleanup, and recovery cadence are not defined by this decision.

## Positive consequences

- Durable storage is limited to information needed for room recovery and metadata.
- Chat and media avoid unnecessary persistence/storage obligations.
- PostgreSQL supports constraints and transactional operations where required.

## Negative consequences

- Recovery is limited by snapshot freshness.
- Empty-room cleanup, retention, and room expiration still need policy decisions.
- Local-file participants must each have compatible media available locally.

## Conditions for reconsidering

Reconsider persistence scope if product requirements call for durable chat, user history, shared media, or recovery guarantees that snapshots cannot provide.

## Unresolved policies

Room TTL, abandoned-room cleanup, snapshot frequency and atomicity, retention, host departure, and recovery behavior after restart.

## Current implementation note

The current Phase 1 schema persists room metadata and membership leases. Local playback metadata and position are memory-only, so the approved recovery-snapshot capability remains future work; no playback database migration is part of local playback implementation.

## Related decision

[ADR 0007](0007-peer-file-transfers.md) stores partial originals in local OPFS and their block checkpoints in IndexedDB. Supabase retains room membership and playback recovery data. No file manifest, range or byte is added to those records.
