# Foyer Architecture

Start with the [system diagram](docs/architecture/overview.md) or the [engineering index](docs/README.md). This reference covers the live state model and socket contracts.

## Local visual interactions

The public route starts with a static poster. The first play or seek mounts the silent demo video and attaches its local MP4 and captions. Both sample positions follow the same media element. Leaving the viewport pauses playback and leaving the route releases its source. This preview has no room, authentication or synchronization dependencies. The entry screen lazily mounts PixelBlast with a static CSS fallback. Joining a room removes the effect. The shared music controller renders the mini-player into the room outlet when watching, keeping the audio element mounted and the video controls unobstructed.

RoomCat owns local pose, gaze and position separately from room playback. Pointer capture and a movement threshold distinguish dragging from petting. Position and enabled state are local preferences. Autonomous walks check interactive element bounds; keyboard arrows provide an alternative to dragging. None of these interactions emit room events.

## Current scope

Rooms support up to three anonymous participants. They can synchronize video, match captions, share a listening queue and transfer original files by consent. PostgreSQL stores room leases and versioned video recovery snapshots. Browser-side workers handle delivery and local media preparation. [Progressive playback](docs/architecture/progressive.md) can feed the existing MSE engine from verified ranges. [ADR 0009](docs/decisions/0009-durable-membership-and-progressive-originals.md) covers ownership, device storage and transfer lifetime.

## Approved technology

### Frontend

- React and TypeScript, built with Vite.
- Tailwind CSS, feature styles and local React components for styling and accessible UI primitives.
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
- Render runs the separate WebSocket-capable Node.js backend; one process owns live room commands while Supabase stores recovery checkpoints.
- Supabase provides managed authentication and persistence.

## System ownership

| Concern                                  | Owner                     | Responsibility                                                                                                                                 |
| ---------------------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| User identity                            | Supabase Auth             | Issues anonymous identities and signed JWTs. The server derives the user ID from a validated JWT; it does not trust a client-supplied user ID. |
| Persistent room data                     | PostgreSQL                | Stores names, visits, ownership, grants, queues, media history, leases and versioned snapshots through server-only RPCs.                       |
| Live connections and presence            | Socket.IO server          | Tracks connected sockets and online participants. Presence is live connection state, not durable identity or room metadata.                    |
| Host authorization and accepted commands | Node.js server            | Verifies permissions and validates commands before changing canonical state.                                                                   |
| Canonical live playback state            | Node.js process           | Holds the authoritative in-memory state while the process is running and assigns revisions/server timestamps to accepted changes.              |
| Local media                              | Each participant's device | Files are selected and played locally; media files are not uploaded to the server or Supabase.                                                 |

## State model and lifecycle

Keep three representations distinct:

1. **Authoritative live state:** Node process memory; used to validate and serialize live room commands.
2. **Persistent recovery snapshot:** PostgreSQL is the approved owner for room recovery snapshots. PostgreSQL stores room metadata, membership leases, and versioned playback recovery snapshots. Snapshot writes use an atomic version compare-and-swap RPC.
3. **Rendered client state:** UI projection received from server events and snapshots. It is never authoritative for permissions, capacity, or accepted playback commands.

### Lifecycle cases

Current lifecycle behavior:

- **Participant disconnects:** A 20-second database membership grace applies; the server removes that user's media readiness when their last Socket.IO connection drops. A returning client re-joins and re-reports readiness if its local `File` object still exists.
- **Host disconnects:** Existing room lifecycle grace and host transfer behavior remain authoritative. Playback metadata and position survive. A surviving browser can re-report readiness. After refresh the host needs a matching original.
- **Backend restarts:** Room and playback metadata recover from PostgreSQL. Playing position is projected from its server timestamp. Clients retain local file/blob URLs across a process restart while the page remains open; after a page refresh, each participant reselects the original local file and reports readiness. Old-process commands are rejected by server-session identity.
- **Subtitle lifecycle:** The host-selected subtitle metadata and revision are in the recovery snapshot; per-user readiness, cue text, files, and local URLs remain in each browser. Replacing media clears the room subtitle. After a browser refresh, participants select their local subtitle files again.
- **Late participant joins:** After joining, the client requests `playback:sync`; the server returns media metadata/readiness and the canonical playback state. The late participant must choose and match a local copy before playback is applied.
- **Two simultaneous join attempts:** PostgreSQL `visit_room` locks the room and enforces the three-person capacity atomically.

Temporary rooms expire after 12 hours. Persistent rooms retain a distinct owner, memberships, queue and paused media when empty. Recovery RPCs reject expired or closed rooms. The snapshot row cascades when its room is deleted; room lifecycle expiry and membership leases remain owned by the existing room-management database functions.

## Security model

- Clients authenticate through Supabase Anonymous Auth. Socket.IO connection credentials carry a Supabase JWT.
- Socket.IO middleware calls Supabase Auth getUser with the supplied token and uses the verified user ID.
- Identity is derived from validated JWT claims. Client-provided user IDs, usernames, host flags, timestamps, and authorization assertions are not trusted.
- The Node.js server checks room membership and action permissions for every protected command. Hiding a control in the UI is not authorization.
- Room invites are private bearer credentials. Room identifiers are random UUIDs, never sequential. Whether a distinct revocable invite token supplements the UUID is unresolved.
- The server enforces the three-person limit atomically; client participant counts and presence alone are insufficient.
- Room and playback operations have per-user rolling limits. Transfer events have separate budgets. See [security boundaries](docs/architecture/security.md).
- Validate all inbound payloads with shared Zod schemas; reject malformed, oversized, stale, or unauthorized commands. Limits and error codes need to be specified with the event contract implementation.
- Store secrets in backend hosting environment configuration and Supabase secret management. Never commit credentials, expose server secrets to Vite/browser code, or log JWTs and invite credentials.
- PostgreSQL access should be restricted through RLS and explicit policies for exposed tables. Server-side database access uses least privilege. Supabase service-role credentials bypass RLS and must be treated as privileged secrets, used only in trusted server environments if their use is approved and required. Never place them in frontend code.

## Implemented Socket.IO event contract

All events use the authenticated Socket.IO connection and validate room/payload data using schemas from `packages/contracts`. Room membership is checked against the authenticated socket's joined room. The backend derives user IDs from its verified Supabase token; playback commands additionally load the current PostgreSQL room snapshot to verify current grants.

### Client to server

| Event              | Payload and behavior                                                                                   | Authorization/result                                                                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `profile`          | A display name, or null for a read                                                                     | The authenticated user’s profile and open visits, ordered by saved status and recency.                                                                                                    |
| `room:settings`    | Room ID, settings version and a [typed action](packages/contracts/src/rooms.ts)                        | Active members only. The database locks the room and checks the permission for each operation. Invitation secrets go only to authorized callers.                                          |
| `playback:buffer`  | Room ID, media ID, server session ID, revision and waiting flag                                        | Only a ready, online member can hold shared playback. The server can pause or release the hold under the [buffering policy](docs/architecture/progressive.md).                            |
| `room:create`      | `{ username, persistent?, name?, grants? }`                                                            | Creates the room and initial membership; acknowledgement returns the authoritative room snapshot.                                                                                         |
| `room:join`        | `{ roomId, username, invite? }`                                                                        | Atomic capacity/membership check; acknowledgement returns the room snapshot.                                                                                                              |
| `room:leave`       | `{ roomId }`                                                                                           | Releases a seat; acknowledgement returns the resulting room snapshot.                                                                                                                     |
| `room:sync`        | `{ roomId }`                                                                                           | Renews membership and returns current room snapshot.                                                                                                                                      |
| `media:select`     | `{ roomId, expectedMediaId?, media: { filename, sizeBytes, mimeType, durationSeconds, fingerprint } }` | Video selection permission. Server generates `mediaId`, resets readiness and playback to paused at zero, then acknowledges the accepted state.                                            |
| `media:remove`     | `{ roomId, mediaId, serverSessionId, expectedRevision }`                                               | Video removal permission. Requires the current selection, server session and revision. Clears video and captions in a single saved snapshot.                                              |
| `media:ready`      | `{ roomId, mediaId, status }`, status `waiting`, `checking`, `ready`, `mismatch`, or `unsupported`     | Any room member can report only their own authenticated user's status. A stale media ID is rejected.                                                                                      |
| `playback:command` | `{ roomId, mediaId, expectedRevision, action, positionSeconds }`, action `play`, `pause`, or `seek`    | Play or seek permission and local readiness are required. Server rejects stale media/revisions, clamps position to duration, increments revision and broadcasts accepted canonical state. |
| `playback:sync`    | `{ roomId, clientSentAt }`                                                                             | Any room member. Server emits current media/readiness and playback state with a server timestamp for client clock-offset estimation.                                                      |
| `subtitle:select`  | `{ roomId, mediaId, subtitle: metadata                                                                 | null }`where metadata contains`subtitleId`, `filename`, `format`, `language`, `sizeBytes`, and full-file `fingerprint`.                                                                   | Subtitle permission. Server validates the strict shared schema, assigns/increments the track revision and clears prior readiness. `null` removes the track. |
| `subtitle:ready`   | `{ roomId, subtitleId, revision, status }`, status `checking`, `ready`, `mismatch`, or `skipped`       | Any authenticated room member may update only their own readiness. User IDs, subtitle contents, local paths, and host flags are not accepted. Stale revisions are rejected.               |

### Server to client

| Event                                                        | Purpose                                                                                                                                                        |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `room:created`, `room:joined`, `room:state`, `room:presence` | Authoritative room membership and presence snapshots.                                                                                                          |
| `media:state`                                                | Current selected media plus per-participant readiness. Media content and local paths are never included.                                                       |
| `media:participant-ready`                                    | A participant readiness change, identified by server-derived user ID.                                                                                          |
| `playback:state`                                             | Accepted canonical state: `{ roomId, mediaId, positionSeconds, isPlaying, revision, updatedAt }`. `updatedAt` is a server epoch timestamp.                     |
| `playback:sync-response`                                     | Includes echoed `clientSentAt`, `serverTime`, media state, canonical playback state, and current subtitle metadata/readiness snapshot for late join/reconnect. |
| `subtitle:state`                                             | Room-scoped subtitle metadata, server track revision and per-participant readiness. No subtitle text or path is transmitted.                                   |
| `room:error`                                                 | Safe error code/message for an asynchronous room or playback failure.                                                                                          |

### Clearing video

The picker sends the selection it expects to replace in `expectedMediaId`, including `null` for an empty room. The server accepts older clients that omit this field. A delayed selection with an obsolete ID is rejected. Deploy the server before a client that uses removal.

An authorized removal waits for pending transport commands. The server checks membership and removal permission inside the existing serialized recovery operation. It advances playback and subtitle revisions, resets position to zero and rate to 1, stops playback and clears media, captions and readiness. The room and its snapshot version survive. The existing nullable snapshot represents this state. A failed save restores both stores before reporting an error. Only a successful save publishes media, playback and subtitle states. On a lost acknowledgement the client requests the authoritative snapshot.

A viewer releases its decoder immediately and reports `waiting` for the active media ID. This also clears its subtitle readiness. Readiness remains transient. The client consumes versioned media snapshots for readiness and checks the previous media revision as well as the playback revision because events can arrive separately.

Local release invalidates in-flight file work and playback commands, stops the media engine, detaches the element and resets caption controls. The source disposer handles the worker, buffer queue and any temporary disk cleanup. React effects release object URLs. Room synchronization stays subscribed for the next selection. Music has its own decoder and queue.

The client rejects older playback revisions. A same-revision sync may reconcile drift without changing the authoritative anchor. It estimates server-clock offset from request send/response receive timestamps, projects the expected position from `updatedAt`, tolerates drift up to 0.25 seconds, adjusts playback rate for moderate drift, and seeks when drift is at least 1.25 seconds. Periodic sync runs every five seconds and on visibility restoration/rejoin.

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

- Render deployment region and long-term plan; initial deployment preparation uses the requested free tier.
- Snapshot retention and recovery behavior after an expired room; recovery RPCs currently reject expired rooms.
- Room cleanup scheduling for records that expire without another room operation.
- Exact invitation-token model and revocation behavior.
- Coordinating request budgets if the service gains multiple replicas.
- Protocol versioning and command idempotency across duplicate user clicks.
- Whether durable room settings beyond minimal metadata are needed.
- The Render service-role credential is required for the server-only recovery RPCs; it is never exposed to clients.

## Independent music and video sessions

The application shell owns the authenticated room socket across the landing, watch and listen routes. The music controller and its single audio element live above route content. Navigation changes the presentation between the listening room and mini-player. Leaving or switching rooms unmounts that room's music controller, releases local Blob URLs and closes its Web Audio context. Full refresh requires selecting files again.

Video snapshots carry a process UUID, `serverSessionId`. A later revision replaces canonical state. A snapshot at the same revision still reconciles the decoder against projected server time. Older snapshots are ignored. A changed process UUID starts a new revision epoch. A surviving media identity can reuse the existing local selection.

Music uses three authenticated requests on the existing socket. `music:sync` returns the queue, transport state, readiness and server time. `music:ready` reports the caller's readiness for a specific queue entry. `music:command` accepts queue or transport edits from authorized current members. The server checks socket membership, validates strict Zod inputs, and broadcasts accepted changes through `music:state`. The music store has its own revision for edits and a sequence number that also orders readiness updates. Competing edits against the same revision require the losing caller to retry. Shuffle reorders the queue once on the server. Repeat supports off, one and all. Natural completion is reported by a ready decoder and checked against the authoritative position and revision.

Queue entries have distinct IDs even when they reference the same file. Local matching uses the existing sampled digest and a half-second duration tolerance. Only the bounded title, artist, album, duration and fingerprint are submitted with additions. Audio bytes, cover images, local paths, volume and the analyser remain in the browser. The session holds up to 100 entries with up to 32 additions per command. Temporary queues reset on server restart. Persistent queues use the music field on the locked room row, without decoder readiness.

## Video recovery snapshots and local Matroska files

`playback_snapshots` stores a versioned JSON snapshot for each open room. The Render server serializes operations per room, reloads the current database version, applies the existing playback/subtitle state stores, then saves authorized changes with compare-and-swap. A database rejection rolls back the in-memory operation before any success broadcast. Playback commands and media/subtitle selection are checkpointed immediately; while playing, sync requests checkpoint projected position at most once per 30 seconds. Browser sync still runs every five seconds for drift correction. Server timestamps project playing position across downtime, while ready reports, presence, files, paths, subtitle cue contents and Blob URLs remain transient. Expired rooms are rejected by both recovery RPCs; snapshot rows cascade when room rows are deleted.

The room matches the original file by size, MIME, duration and SHA-256 of the size and first/last 64 KiB samples. A local audio switch, remux or transcode changes the playback source only. Peers can use different browser pipelines and audio languages for the same room media ID. See [local media engine](docs/MEDIA_ENGINE.md) for supported tracks, memory limits, source lifetime and verification.

## Private file transfer

[ADR 0007](docs/decisions/0007-peer-file-transfers.md) adds a browser-to-browser data plane for explicitly offered local files. Socket.IO remains the only authority for room commands, authorization and peer signaling. No transfer byte or progress field is added to a room snapshot. The server uses the existing Supabase identity and membership checks. Transfer state, OPFS and IndexedDB are local to each participant.

| Socket.IO event   | Purpose                                                                                                                               |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `transfer:lease`  | Authenticate a room-bound page session and return other eligible member sessions                                                      |
| `transfer:peer`   | Notify an existing eligible participant of a new session                                                                              |
| `transfer:ice`    | Return server-configured STUN and short-lived TURN credentials to the requesting lease                                                |
| `transfer:signal` | Forward one validated, sequenced request, availability list, offer, decision, transfer control, SDP or candidate to the intended peer |

The room provider surrounds both routes and the existing music controller. It owns transfer lifecycle across view changes and socket replacement. Media components register their matching selections and explicit open actions through a small catalog. Transferring never edits the host, queue or playback clock. The [protocol and recovery reference](docs/TRANSFERS.md) describes disk ordering, retry policy, quotas and range-driven preparation.
