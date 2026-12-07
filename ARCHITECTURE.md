# Afterhours Architecture

This document records the approved initial architecture. It defines system boundaries and contracts, not implemented behavior. Room operations, authentication integration, persistence, and realtime communication are planned work; they are not part of the current static Phase 0 application.

## Current implementation status (Phase 1)

Room/auth scaffolding is now implemented in source: the browser restores/creates Supabase anonymous sessions; Socket.IO verifies access tokens through Supabase Auth; room RPCs are defined in the first migration; and room events, lobby and participant rendering are implemented. This is not yet verified against a configured Supabase project. Apply the migration and configure the environment values described in `DEVELOPMENT.md` before expecting the end-to-end workflow to work. Automated real-database, concurrent-join, and multi-browser tests are not yet present.

## Approved technology

### Frontend

- React and TypeScript, built with Vite.
- Tailwind CSS and shadcn/ui for styling and accessible UI primitives.
- React Router for client-side routes.

### Backend

- Node.js and TypeScript.
- Express for minimal HTTP health endpoints.
- Socket.IO as the sole authority and transport for live room communication and participant presence.
- Zod for runtime validation of untrusted inputs and shared event contracts.

### Managed services

- Supabase Anonymous Auth issues browser identities and JWTs.
- Supabase PostgreSQL stores persistent room metadata and recovery snapshots.
- Supabase Realtime is not used for room communication.

### Shared contracts and deployment

- npm workspaces manage `apps/web`, `apps/server`, and `packages/contracts` as one repository with shared dependency management and local package linking.
- `packages/contracts` owns shared Zod schemas and TypeScript event types so client and server use the same wire contract.
- Cloudflare Pages hosts the frontend.
- A separate WebSocket-capable Node.js hosting provider runs the backend. Provider selection remains open pending deployment evaluation.
- Supabase provides managed authentication and persistence.

## System ownership

| Concern | Owner | Responsibility |
|---|---|---|
| User identity | Supabase Auth | Issues anonymous identities and signed JWTs. The server derives the user ID from a validated JWT; it does not trust a client-supplied user ID. |
| Persistent room data | PostgreSQL | Stores room metadata and recovery snapshots. Persistence policy and schema remain to be decided. |
| Live connections and presence | Socket.IO server | Tracks connected sockets and online participants. Presence is live connection state, not durable identity or room metadata. |
| Host authorization and accepted commands | Node.js server | Verifies permissions and validates commands before changing canonical state. |
| Canonical live playback state | Node.js process | Holds the authoritative in-memory state while the process is running and assigns revisions/server timestamps to accepted changes. |
| Chat | Socket.IO server | Initial chat is ephemeral; durable chat history is outside this architecture's initial scope. |
| Local media | Each participant's device | Files are selected and played locally; media files are not uploaded to the server or Supabase. |

## State model and lifecycle

Keep three representations distinct:

1. **Authoritative live state:** Node process memory; used to validate and serialize live room commands.
2. **Recovery snapshot:** PostgreSQL; persistent room metadata and a playback/state snapshot for recovery. Snapshot frequency, transaction boundary, expiration, and recovery guarantees are unresolved.
3. **Rendered client state:** UI projection received from server events and snapshots. It is never authoritative for permissions, capacity, or accepted playback commands.

### Lifecycle cases

The following cases are requirements, while policy details not approved yet remain open:

- **Participant disconnects:** Socket.IO connection/presence changes. Whether membership is retained, how long reconnect grace lasts, and when a participant slot is released are unresolved.
- **Host disconnects:** The host connection is no longer present. Host transfer, grace period, and whether playback continues unchanged are unresolved. Server authorization remains mandatory for all commands.
- **Backend restarts:** In-memory live state is lost. PostgreSQL snapshots are the planned recovery source. Snapshot write cadence, stale-snapshot handling, room availability during restart, and whether a room resumes or expires need decisions.
- **Late participant joins:** The server must provide enough current room/playback state for the client to render and synchronize. Exact join handshake/event shape and treatment of unavailable local media are unresolved.
- **Two simultaneous join attempts:** The three-person cap must be enforced atomically by trusted server-side logic. The mechanism for serializing joins and which requester is rejected on a full room are unresolved.

Room lifecycle decisions must define room expiration, abandoned-room cleanup, host departure, reconnect semantics, and snapshot retention before implementation.

## Security model

- Clients authenticate through Supabase Anonymous Auth. Socket.IO connection credentials carry a Supabase JWT.
- The Socket.IO server validates the JWT signature, issuer, audience, expiry, and relevant claims against trusted Supabase configuration. Exact library/configuration is an implementation decision.
- Identity is derived from validated JWT claims. Client-provided user IDs, usernames, host flags, timestamps, and authorization assertions are not trusted.
- The Node.js server checks room membership and host authorization for every protected command. Hiding a control in the UI is not authorization.
- Room invites are private bearer credentials. Room identifiers are random UUIDs, never sequential. Whether a distinct revocable invite token supplements the UUID is unresolved.
- The server enforces the three-person limit atomically; client participant counts and presence alone are insufficient.
- Apply rate limits to connection attempts, joins, commands, and chat. Exact limits, windows, storage, and provider-specific implementation remain unresolved.
- Validate all inbound payloads with shared Zod schemas; reject malformed, oversized, stale, or unauthorized commands. Limits and error codes need to be specified with the event contract implementation.
- Store secrets in backend hosting environment configuration and Supabase secret management. Never commit credentials, expose server secrets to Vite/browser code, or log JWTs and invite credentials.
- PostgreSQL access should be restricted through RLS and explicit policies for exposed tables. Server-side database access uses least privilege. Supabase service-role credentials bypass RLS and must be treated as privileged secrets, used only in trusted server environments if their use is approved and required. Never place them in frontend code.

## Initial Socket.IO event contract

These names and fields describe the proposed initial wire contract. Schemas, bounds, acknowledgements, error codes, retry/idempotency behavior, and protocol versioning must be finalized in `packages/contracts` before implementation. All events are scoped to the authenticated connection and a room; room identity is validated and authorization is server-side.

### Client to server

| Event | Responsibility and expected fields | Validation and acknowledgement |
|---|---|---|
| `room:create` | Request room creation; `{ requestId }`. User identity comes from the validated JWT. | Validate request ID and connection identity. Ack with `{ ok, roomId, revision, state, serverTimestamp }` or a typed error. |
| `room:join` | Join an existing invited room; `{ requestId, roomId, inviteToken? }`. `inviteToken` is optional only if UUID invitation itself is the approved bearer credential. | Validate UUID and invite credential; atomically enforce capacity and membership uniqueness. Ack with `{ ok, roomId, participants, playback, revision, serverTimestamp }` or typed error. Invite-token policy remains unresolved. |
| `room:leave` | Leave room; `{ requestId, roomId }`. | Validate membership. Ack with `{ ok }` or typed error. Disconnect cleanup and explicit leave semantics need alignment. |
| `playback:command` | Request a host command; `{ requestId, roomId, command, media?, positionSeconds?, expectedRevision }`. `command` is one of `load`, `play`, `pause`, `seek`. | Validate command-specific fields, limits, revision, membership, and host authority. Ack only after acceptance with `{ ok, revision, serverTimestamp, playback }`; otherwise typed error. |
| `chat:send` | Send ephemeral text; `{ requestId, roomId, messageId, text }`. | Validate membership, text length/content handling, identifier, and rate limit. Ack with `{ ok, messageId, serverTimestamp }` or typed error. Timestamp and sender ID are server-derived. |

### Server to client

| Event | Responsibility and expected fields | Client handling |
|---|---|---|
| `room:state` | Deliver current room snapshot; `{ roomId, revision, serverTimestamp, playback, participants }`. | Validate schema and room scope; replace rendered state only if revision is current/newer. |
| `room:participant-joined` | Announce participant presence; `{ roomId, participant, revision, serverTimestamp }`. | Validate and apply idempotently; do not infer authorization from presentation data. |
| `room:participant-left` | Announce presence removal; `{ roomId, userId, revision, serverTimestamp }`. | Validate and apply idempotently. Disconnect/leave reason exposure remains undecided. |
| `playback:state` | Broadcast an accepted canonical playback change; `{ roomId, revision, serverTimestamp, playback }`. | Ignore stale revisions; use server timestamp/revision to reconcile local playback. |
| `chat:message` | Deliver ephemeral room message; `{ roomId, messageId, userId, text, serverTimestamp }`. | Render as text, validate room scope, deduplicate by message ID. |
| `room:error` | Report asynchronous room-scoped failure; `{ roomId?, requestId?, code, message }`. | Treat code as stable machine-readable result and message as safe display text; exact codes remain to be specified. |

### Playback state fields

The canonical playback payload should include `{ mediaType, mediaId, positionSeconds, status, revision, serverTimestamp }`; `status` distinguishes at least playing and paused, with further buffering/ended/error semantics to be defined. Accepted changes receive a monotonically increasing per-room revision and server-generated timestamp. Clients cannot assign either value. The command revision precondition and conflict response policy need to be finalized before implementation.

## Monorepo layout

```text
apps/
  web/                 # React browser application
  server/              # Node.js, Express health endpoints, Socket.IO authority
packages/
  contracts/           # Shared Zod schemas and TypeScript event types
supabase/
  migrations/          # Versioned PostgreSQL schema migrations
docs/
  decisions/           # Architecture decision records
```

npm workspaces provide one repository-level dependency graph, consistent scripts, and local linking between the apps and contracts package without publishing it. The contracts package keeps client/server event names, payload types, and runtime validation aligned; it must remain a small wire-contract package rather than a general shared-code dumping ground.

## Open decisions

- Backend hosting provider, deployment region, health-check path, and scaling plan.
- Reconnect grace period, membership slot release, host transfer, and empty-room behavior.
- Snapshot write cadence, recovery guarantees, room expiration, and cleanup policy.
- Exact invitation-token model and revocation behavior.
- Rate-limit values and enforcement storage.
- Event error codes, payload bounds, command idempotency, revision conflicts, and protocol versioning.
- Whether durable room settings beyond minimal metadata are needed.
- Detailed RLS policies and whether trusted server access ever requires a service-role credential.
