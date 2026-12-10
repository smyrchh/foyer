# Afterhours from the inside

This is a single guide to reading, running, debugging and changing the Afterhours repository. It describes the checked-out implementation at `e07cc6a` on `main`. Hosting configuration in source control describes the intended deployment. It does not establish which revision is currently live.

## Contents

1. [The core idea](#1-the-core-idea)
2. [How the repository fits together](#2-how-the-repository-fits-together)
3. [Identity and room lifecycle](#3-identity-and-room-lifecycle)
4. [The realtime protocol](#4-the-realtime-protocol)
5. [Local video and synchronization](#5-local-video-and-synchronization)
6. [Subtitles](#6-subtitles)
7. [Shared music](#7-shared-music)
8. [The frontend and its visual effects](#8-the-frontend-and-its-visual-effects)
9. [Run and verify it yourself](#9-run-and-verify-it-yourself)
10. [Production and operational limits](#10-production-and-operational-limits)
11. [How to read and change the code](#11-how-to-read-and-change-the-code)

## 1. The core idea

Afterhours creates private rooms for up to three participants. One person can control synchronized local video, and room members can collaboratively control a shared music queue. Each browser opens its own media. The application coordinates what to play and where to play it through small messages containing metadata, IDs, readiness, timestamps and commands. A copy of the movie, song or subtitle file never travels between participants through Afterhours. Album artwork also stays on the device that loaded it.

```mermaid
flowchart LR
    Pages[Cloudflare Pages] -->|Delivers the React app| Browser[Participant browser]
    Disk[Participant local files] -->|Browser file picker| Browser
    Browser <-->|Anonymous session| Auth[Supabase Auth]
    Browser <-->|Typed Socket.IO events| Node[Node on Render]
    Node -->|Validates access token| Auth
    Node <-->|Privileged room functions| DB[Supabase PostgreSQL]
    Node --- Live[In-memory video, subtitle and music state]
```

| Data or decision                                                                                  | Owner                  | Lifetime                                                                    |
| ------------------------------------------------------------------------------------------------- | ---------------------- | --------------------------------------------------------------------------- |
| User identity and access token                                                                    | Supabase Auth          | Auth session is persisted by the browser SDK and tokens can refresh         |
| Room ID, host, capacity and membership leases                                                     | PostgreSQL             | Survives a Node restart, subject to room and lease rules                    |
| Active Socket.IO room and connected socket IDs                                                    | Node                   | Exists for the current connections and process                              |
| Shared video selection and transport, subtitle selection and readiness, music queue and transport | Node                   | Lost when the process restarts                                              |
| Actual movie, music, subtitle text, cover pixels and decoder position                             | Browser                | File selections and Blob URLs generally end on refresh or component cleanup |
| Cat position and visibility, music view and ambient video preference                              | Browser `localStorage` | Remains on that browser profile until changed or cleared                    |

Ownership tells you where to debug. A room that says it is full is a database-level concern. A valid pause that never reaches another participant is a transport or client reconciliation concern. A matched file whose player stays black points toward local decoding, autoplay or rendering. A broken record animation can be investigated separately from music synchronization.

## 2. How the repository fits together

| Start here                                                                                                                             | What it owns                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Root [`package.json`](../package.json), [`package-lock.json`](../package-lock.json), [`.node-version`](../.node-version)               | npm workspace graph, shared scripts, exact dependency resolutions and supported Node version  |
| [`apps/web/src/main.tsx`](../apps/web/src/main.tsx), [`App.tsx`](../apps/web/src/App.tsx)                                              | React bootstrapping, routing, identity, room socket, room entry and shared presentation shell |
| [`apps/web/src/features/playback`](../apps/web/src/features/playback), [`apps/web/src/features/music`](../apps/web/src/features/music) | Browser media integration, synchronization decisions and feature UI                           |
| [`apps/server/src/index.ts`](../apps/server/src/index.ts), [`app.ts`](../apps/server/src/app.ts)                                       | Node bootstrapping, HTTP health endpoint and Socket.IO authentication                         |
| [`apps/server/src/realtime`](../apps/server/src/realtime)                                                                              | Request validation, permissions, acknowledgements and broadcasts                              |
| [`apps/server/src/services`](../apps/server/src/services)                                                                              | Supabase RPC wrapper and in-memory state machines                                             |
| [`packages/contracts/src/index.ts`](../packages/contracts/src/index.ts), [`music.ts`](../packages/contracts/src/music.ts)              | Zod validation and client/server event types                                                  |
| [Room migration](../supabase/migrations/202612070001_room_management.sql)                                                              | SQL tables, constraints, privileges and room operations                                       |

**Monorepo** means that these projects share a checkout and lockfile. **Workspace** means npm knows how to install and link their packages. Both apps import `@afterhours/contracts` through a local workspace link. This package exports JavaScript and TypeScript declarations from its `dist/` directory. That is why root scripts build contracts before running the apps or tests, and why manually running a workspace tool against stale output can give surprising results after a schema edit.

The frontend is a React single-page app built by Vite. React Router interprets `/` as room entry, `/room/:roomId` as Watch or room entry for an unjoined user, and `/room/:roomId/music` as Music. The backend attaches Socket.IO and Express to the same Node HTTP server. Express exposes `GET /health`. The room and playback operations arrive as socket events. SQL migrations stay separate from JavaScript builds.

The architecture decisions explain why the project adopted this split: managed identity and storage reduce backend work, while a single Node authority makes it possible to order live edits and enforce permissions centrally. The code currently uses Socket.IO for rooms and PostgreSQL for room metadata and leases. Some older docs describe future recovery snapshots, chat or YouTube. Those features are not implemented in this checkout. Read the [backend decision](decisions/0002-hybrid-backend.md), [state authority decision](decisions/0003-state-authority.md) and [persistence decision](decisions/0004-persistence.md) for the historical context.

## 3. Identity and room lifecycle

### From page load to an authenticated connection

1. [`lib/supabase.ts`](../apps/web/src/lib/supabase.ts) creates the frontend Supabase client with the project URL and a publishable key. The SDK persists sessions and refreshes tokens.
2. [`lib/auth.ts`](../apps/web/src/lib/auth.ts) calls `getSession()`. When no session exists, it calls `signInAnonymously()`. Anonymous sign-in still creates a real authentication identity. The display name typed into the form is independent of that identity.
3. `useIdentity` in `App.tsx` tracks the user ID and access token and subscribes to auth changes. `SessionRoutes` constructs a [typed room socket](../apps/web/src/lib/room-socket.ts) with `auth: { token }` and explicit connection timing. Token changes can create a new socket.
4. Middleware in the [server entry point](../apps/server/src/index.ts) reads `socket.handshake.auth.token`, asks Supabase Auth to validate it with `auth.getUser(token)`, and sets `socket.data.userId` from the verified user. Invalid connections fail with `UNAUTHENTICATED`.
5. Event handlers use the verified ID for permissions and RPC calls. A nickname, room URL, browser-stored join marker or client-side host indicator cannot grant access by itself.

An access token proves identity to the backend. An invitation UUID identifies which room someone wants to join. Knowing the UUID and having a valid session lets someone attempt the join, so treat invite URLs as private. The app does not issue separate revocable invitation tokens. [Supabase anonymous authentication](https://supabase.com/docs/guides/auth/auth-anonymous)

### From a room action to a database transaction

```mermaid
sequenceDiagram
    participant B as Browser
    participant S as Socket.IO server
    participant P as PostgreSQL
    B->>S: room:join with roomId and username
    S->>S: Rate limit and validate payload
    S->>P: join_room with verified user ID
    P->>P: Lock room row and check capacity
    P-->>S: Room snapshot or error
    S->>S: Join socket channel and remember membership
    S-->>B: Acknowledge with room snapshot
    S-->>B: Broadcast updated room state to members
```

[`realtime/rooms.ts`](../apps/server/src/realtime/rooms.ts) ties events to [`room-management.ts`](../apps/server/src/services/room-management.ts). A Supabase **RPC** here is a call to a PostgreSQL function over the Supabase API. The server passes a verified user ID and validated arguments. PostgreSQL functions return JSON snapshots, which the wrapper exposes as `RoomSnapshot`. This wrapper is a TypeScript boundary and does not independently parse every returned field.

The migration makes the following rules explicit:

- `rooms` uses a random UUID as its primary key, references the host's `auth.users` identity and stores capacity, status and expiry. New rooms have a twelve-hour expiry and a capacity of three.
- `room_members` has a composite primary key `(room_id, user_id)`, so a user cannot occupy two seats in the same room. It stores a display name, host flag, online flag, join time and lease expiry. Foreign keys tie membership to room and identity.
- `create_room` writes the room and initial host membership together. `join_room` locks the room using `SELECT ... FOR UPDATE` before processing a join. Two new users competing for the final seat are serialized at the database row. Counting participants in React would not provide that guarantee.
- Joining with an existing membership refreshes it. For a new membership, the function removes expired member rows before counting seats and can assign host to the earliest remaining member when the previous host row is gone. On explicit host leave, `leave_room` gives the role to the earliest remaining member or closes the room if no one remains.
- `room_snapshot` builds camelCase JSON for the apps and excludes expired member leases. It can include offline participants whose grace period has yet to end. Row-level security is enabled, direct access is revoked from `anon` and `authenticated`, and the privileged room functions grant execution to `service_role`. The trusted Node server uses a server-only key.

`online` and `member` have different meanings. The server tracks socket IDs per room and user, so disconnecting one tab does not necessarily remove the user while another socket is active. A server-side heartbeat tries to renew an active socket's lease every 10 seconds. Renewal grants 45 seconds. Losing the last connection marks the participant offline and gives them a 20-second lease. On reconnect the browser can re-emit `room:join` for the remembered room. Explicit leave can remove membership immediately when no socket for that user remains.

There is no separate general-purpose expiry sweeper in this repository. A snapshot filtering expired leases differs from a scheduled job that persists closed/expired status or deletes abandoned rooms. Read the SQL paths if working on expiry or host transfer, especially the cases where a host disconnects instead of pressing Leave. [PostgreSQL row-level locks](https://www.postgresql.org/docs/current/explicit-locking.html#LOCKING-ROWS)

Two SQL details matter when following this flow. `SECURITY DEFINER` runs a function with its owner's privileges, which makes the explicit execution grants and restricted `search_path` part of the access boundary. Also, the `join_room` expiry branch attempts a status update and then raises `ROOM_EXPIRED`. An uncaught PostgreSQL exception aborts the statement or transaction, so that rejection should not be read as proof that the `expired` status was persisted. The expiry timestamp still blocks new joins through that function.

## 4. The realtime protocol

Socket.IO gives the app named events, acknowledgements and room-scoped broadcasts. It runs over Engine.IO transport and provides reconnection behavior. `socket.emit(...)` sends to the connected peer. On the server, `io.to(roomId).emit(...)` sends to sockets in that room. An acknowledgement callback confirms the result to the requester. A broadcast tells the participants what canonical state to render. A timeout describes what the client observed and does not by itself prove the server never accepted the operation. [Socket.IO event and acknowledgement API](https://socket.io/docs/v4/emitting-events/)

| Feature         | Client uses                                           | Server returns or publishes                                                                      | Permission                                                               |
| --------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Room lifecycle  | `room:create`, `room:join`, `room:leave`, `room:sync` | Acknowledged `RoomSnapshot`, plus `room:created`, `room:joined`, `room:state`, `room:presence`   | Authenticated identity, with membership checks where required            |
| Video selection | `media:select`, `media:ready`                         | `MediaState`, `media:state`, `media:participant-ready`                                           | Host selects, each participant reports their own readiness               |
| Video transport | `playback:command`, `playback:sync`                   | Accepted `playback:state`, requester-only `playback:sync-response`                               | Ready host commands, room members can request sync                       |
| Captions        | `subtitle:select`, `subtitle:ready`                   | Acknowledgement and `subtitle:state`                                                             | Host chooses/removes track, each participant reports their own readiness |
| Music           | `music:sync`, `music:ready`, `music:command`          | Sync acknowledgement with snapshot and server time, room-wide `music:state` for accepted changes | Open-room membership, local readiness required for certain actions       |

Shared schemas in [`packages/contracts/src/index.ts`](../packages/contracts/src/index.ts) and [`music.ts`](../packages/contracts/src/music.ts) describe inputs. TypeScript helps a repo contributor send the right shape, while the server uses Zod `safeParse` because a network client can send any JSON regardless of the declared type. Authorization is another step: a syntactically valid `seek` from a non-host must still be rejected. State-machine checks come after identity and permission: even a host cannot apply an old revision to the wrong media.

```ts
// The pattern used in the shared contracts, simplified.
const roomCreateSchema = z.object({
  username: z.string().trim().min(1).max(32),
})
type RoomCreateInput = z.infer<typeof roomCreateSchema>

const parsed = roomCreateSchema.safeParse(input)
if (parsed.success) {
  // TypeScript now knows parsed.data is a RoomCreateInput.
  useValidatedUsername(parsed.data.username)
}
```

Here `typeof` obtains the schema's TypeScript type, `z.infer` derives the validated value type, and the literal `success` field narrows the union. The same idea is used by `FeatureAck<T>` with branches tagged by `ok`, by video commands tagged by `action`, and by music actions tagged by `type`. A **generic** such as `FeatureAck<PlaybackState>` keeps common error handling while specifying the success value for that feature. `.strict()` rejects extra fields on schemas that opt into it. [Zod parsing and inference](https://zod.dev/basics) · [TypeScript narrowing](https://www.typescriptlang.org/docs/handbook/2/narrowing.html)

## 5. Local video and synchronization

Start with [`LocalPlaybackRoom.tsx`](../apps/web/src/features/playback/LocalPlaybackRoom.tsx) for the browser flow, [`realtime/playback.ts`](../apps/server/src/realtime/playback.ts) for enforcement and [`playback-state.ts`](../apps/server/src/services/playback-state.ts) for the transitions.

### Getting the same file on both sides

1. A participant selects or drops a file. [`media.ts`](../apps/web/src/features/playback/media.ts) recognizes MP4/WebM by MIME hint or extension. Container type is only a first filter. The browser still has to decode the streams inside the container.
2. An object URL such as `blob:…` lets a native `<video>` element read the selected `File` locally. It is bound to that browser's data and is not a shareable file link. The player reads metadata, waits for decoder readiness and handles unsupported formats, errors or timeouts.
3. The browser calculates a SHA-256 fingerprint from eight bytes encoding the file size plus the first and last 64 KiB. This bounds how much of a large movie must be read. Two copies renamed differently can match. This sampled hash is a practical matching heuristic and does not verify every byte of a long file.
4. The host's `media:select` publishes filename, size, MIME type, duration and digest. The server assigns a fresh `mediaId`, clears prior readiness, starts the new video paused at zero and resets the room subtitle selection for the replaced media.
5. Guests choose their own copy and compare size, MIME, fingerprint and duration within half a second. `media:ready` reports status for the current `mediaId` under the socket's verified identity. A guest who has not matched a playable copy cannot render the synchronized video. [MDN object URLs](https://developer.mozilla.org/en-US/docs/Web/API/URL/createObjectURL_static)

### What a play command does

The server validates the requested action and position, checks socket membership and host authority, then passes the command to `PlaybackStateStore`. The store checks the active `mediaId`, the submitted `expectedRevision`, and host readiness. It clamps position to the duration and publishes the new state with a higher revision and its own `updatedAt` timestamp. A seek changes position while preserving the playing/paused flag. The `<video>` element and its controls remain a local projection of that shared state. The server does not receive a feed of constantly changing video times.

The player requests `playback:sync` periodically, roughly every five seconds, and also syncs around joining and returning to a visible tab. Its response contains the echoed send time, server time, video metadata/readiness, playback state and subtitle state. [`synchronization.ts`](../apps/web/src/features/playback/synchronization.ts) implements the math:

```text
clock offset       = server reply time - midpoint(client send, client receive)
estimated server   = client current time + clock offset
playing position   = stored position + max(0, estimated server - updatedAt) / 1000
paused position    = stored position
```

Times in the offset calculation are epoch milliseconds. Media positions are seconds. For example, if the request goes out at client time `10000`, comes back at `10200`, and the server reports `10600`, the estimated offset is `+500 ms`. A state that recorded `30.0 s` at server time `10600` projects to `32.0 s` when the estimated server clock reaches `12600`; a paused state still projects to `30.0 s`. This is an estimate based on the round-trip midpoint, so uneven network delay still leaves error.

| Incoming state or local drift             | Result                                                                                            |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Older revision in the same server process | Ignore stale state                                                                                |
| Equal revision in the same process        | Keep canonical state and reconcile the local decoder                                              |
| Newer revision                            | Accept canonical state and apply it locally                                                       |
| Fresh `serverSessionId`                   | Reset previous playback state and selection, allowing the new process to start from revision zero |
| Absolute video drift at most 0.25 s       | Normal speed                                                                                      |
| Drift above 0.25 s and below 1.25 s       | Temporarily use `0.9×` or `1.1×` to catch up or slow down                                         |
| Drift at least 1.25 s                     | Seek to the projected time                                                                        |

The client tracks retired process identities to reject delayed traffic after a restart. This solves two separate problems: revisions stop late replies from undoing newer commands, and equal-revision reconciliation corrects a decoder that has drifted during perfectly ordinary playback. Keep them separate when editing this feature. A browser can still buffer or block `play()` until a gesture. Local readiness, autoplay and error displays report that browser state without claiming shared authority.

## 6. Subtitles

The host picks the shared track and participants can provide matching local `.srt` or `.vtt` copies or skip it. The server knows the selected video's ID, the subtitle metadata, the current subtitle revision and each participant's reported readiness. It does not receive cue text or render the captions. Start with [`SubtitleControls.tsx`](../apps/web/src/features/playback/SubtitleControls.tsx), [`subtitles.ts`](../apps/web/src/features/playback/subtitles.ts), the [socket handlers](../apps/server/src/realtime/subtitles.ts) and the [store](../apps/server/src/services/subtitle-state.ts).

- The parser normalizes common newline and BOM variations, validates cue times and ordering, and limits input to 1 MiB and 20,000 cues. It hashes the **entire file** with SHA-256. Matching requires format, size and fingerprint, so whitespace or encoding changes can make apparently identical subtitles mismatch.
- The host's `subtitle:select` chooses metadata for the current video, or sends `null` to remove subtitles. The server increments a track revision. `subtitle:ready` applies to that track ID and revision, so a report for the last track cannot alter the current one.
- The browser converts the parsed cues into WebVTT, escapes cue text and creates a local Blob URL. It attaches the text track to the existing video element. The video clock controls cue display through play, pause and seek. There is no separate subtitle clock to synchronize.
- Offset, visibility, size, color and contrast are local preferences in the controls. The offset is limited to ±10 seconds in quarter-second increments. Changing it regenerates the local WebVTT and old object URLs are revoked. Track replacement and media replacement reset shared readiness.

If a participant sees no text, begin with local track matching and caption mode, then inspect whether the native text track has active cues at the video's current time. A successful `subtitle:state` broadcast alone cannot demonstrate that captions rendered.

## 7. Shared music

Music shares the room connection and identity, and it has its own state machine. Any current member can edit the queue or seek, unlike video transport. The main pieces are [`MusicPlayer.tsx`](../apps/web/src/features/music/MusicPlayer.tsx), [`useRoomMusic.ts`](../apps/web/src/features/music/useRoomMusic.ts), [`audio.ts`](../apps/web/src/features/music/audio.ts), [`realtime/music.ts`](../apps/server/src/realtime/music.ts) and [`music-state.ts`](../apps/server/src/services/music-state.ts).

### Add a track, then match it

`inspectAudio` lazy-loads `music-metadata`, extracts useful tags and optionally embedded JPEG/PNG/WebP artwork, and checks browser-readable metadata with a temporary `<audio>` element. Title falls back to the filename. Format support depends on the browser. The local library maps fingerprints to `File` and optional cover `Blob` objects. The server receives bounded title, artist, album, duration and fingerprint values. A queue entry gets its own UUID even when two entries refer to the same file. An add command can include up to 32 tracks and a queue holds up to 100 entries.

A second participant sees the shared queue but has no playable bytes until they pick matching files. Music uses the same sampled fingerprint algorithm as video, plus a half-second duration tolerance. Matching local files need not add more items to the queue. Only the active entry's ready state is tracked for playback. Volume, analyser output and artwork appearance remain local.

### Transport and concurrent edits

`music:sync` returns the queue, active track, position, playing flag, repeat setting, readiness and server time. The hook listens for broadcasts, syncs periodically and confirms that the current socket has synchronized before the decoder follows it. The browser projects the expected time using server timestamp and estimated offset. During playback, it seeks if drift exceeds `0.75 s` and adjusts speed by `±2.5%` for drift above `0.1 s` within that bound. Paused playback seeks for discrepancies above `0.05 s`.

Music tracks two numbers. **Revision** protects commands from competing changes. **Sequence** orders snapshots, including readiness updates that should not invalidate other participants' edit revisions. If two people send changes with the same revision, the first accepted command advances it. A stale command receives a retryable error. Play/pause/seek, selecting, removing, moving, shuffling and repeat use the same store. Shuffle reorders the actual queue on the server. Repeat controls behavior when a track naturally finishes. A ready client reporting `ended` must be close enough to the authoritative ending, and the revision check prevents two clients from advancing the same end twice.

The audio tag lives above route content inside `MusicPlayer`, which the shell keys by room and identity. The full player can render into a route outlet through a **portal** while the mini-player appears on other views. A portal changes where presentation DOM is inserted. The audio element stays in its original tree. Vinyl and album-art modes similarly change presentation without replacing audio or emitting a command. A room change or explicit leave removes that room's player and cleans up local resources. Refresh preserves the server queue if the process is still running, but files must be matched again. Restarting Node clears the queue.

## 8. The frontend and its visual effects

[`App.tsx`](../apps/web/src/App.tsx) is the ownership map. It knows the route, active room, identity and socket. Watch remains mounted and hidden when switching to Music inside the same room. The music player and cat live above the route content. Going home can keep music in the mini-player. That does not mean the Watch route's `<video>` survives navigation out of the room route.

| Feature                      | Where to look                                                                                                                                                                                                                          | What is local                                                                                                                                                                                                                                                                                    |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Styling and tactile controls | [`styles.css`](../apps/web/src/styles.css), [`redesign.css`](../apps/web/src/redesign.css), [`Controls.tsx`](../apps/web/src/components/media/Controls.tsx), [`KeycapButton.tsx`](../apps/web/src/components/ui/KeycapButton.tsx)      | Tailwind v4 plus ordinary CSS, semantic buttons, timeline, volume and status. The keycap wrapper is repo-native.                                                                                                                                                                                 |
| Pixel field                  | [`AppBackground.tsx`](../apps/web/src/components/ui/AppBackground.tsx), [`PixelBlast.jsx`](../apps/web/src/components/ui/PixelBlast.jsx), [`PixelBlast.css`](../apps/web/src/components/ui/PixelBlast.css)                             | One renderer across routes, with landing/room/music/video profiles. Window-level pointer tracking does not put the canvas above input targets. It handles context loss, reduced motion and hidden/offscreen rendering. `PixelBlast.d.ts` is the TypeScript interface to the vendored JavaScript. |
| Room cat                     | [`RoomCat.tsx`](../apps/web/src/components/ui/RoomCat.tsx)                                                                                                                                                                             | Pixel-art SVG, pointer capture, thresholded drag, petting, clamped position, keyboard movement, obstacle-aware idle wandering and music-aware gaze. The toggle can be rendered in the active route header through a portal.                                                                      |
| Music presentation           | [`VinylRecord.tsx`](../apps/web/src/features/music/VinylRecord.tsx), [`TiltedCard.tsx`](../apps/web/src/components/ui/TiltedCard.tsx), [`music.css`](../apps/web/src/features/music/music.css)                                         | The saved preference switches between a spinning record and a tilting sleeve. The visual angles follow playback, and artwork colors are sampled locally. The visualizer uses the browser's Web Audio analyser.                                                                                   |
| Video presentation           | [`LocalPlaybackRoom.tsx`](../apps/web/src/features/playback/LocalPlaybackRoom.tsx), [`AmbientVideoGlow.tsx`](../apps/web/src/features/playback/AmbientVideoGlow.tsx), [`playback.css`](../apps/web/src/features/playback/playback.css) | The ambient canvas samples local frames at low resolution and supplies colors outside the video. Cinema/focus mode suppresses decorative effects. Fullscreen and picture-in-picture depend on browser support.                                                                                   |

Three React concepts explain most of the UI code. `useState` stores things that need a rerender, such as an error or a selected view. `useRef` holds mutable values or DOM nodes without rerendering every time, such as a video element, the most recent socket snapshot or an animation angle. `useEffect` connects a component to an external system and returns cleanup for subscriptions, frame callbacks, timers and URLs. In development, React Strict Mode exercises setup and cleanup more than once. If a socket listener fires twice or two render loops persist, check that cleanup removes the exact listener and cancels the matching callback. [React effects and cleanup](https://react.dev/reference/react/useEffect)

## 9. Run and verify it yourself

Use Node **22.23.4** and npm **10 or 11**. From the root, install with `npm ci`. Use a development Supabase project with Anonymous Sign-ins enabled and the [room migration](../supabase/migrations/202612070001_room_management.sql) applied. For local setup, the file names and values are:

| File                  | Variables                                                               | Purpose                                                                                                        |
| --------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `apps/web/.env.local` | `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_SOCKET_URL` | Project URL, public browser key and socket URL, normally `http://localhost:3001` locally                       |
| `apps/server/.env`    | `PORT`, `WEB_ORIGIN`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`             | Local port `3001`, allowed frontend origin such as `http://localhost:5173`, project URL and private server key |

Copy the corresponding tracked `.env.example` files as templates. `VITE_` values are included in browser output, so use public configuration there. Server keys belong only in the server environment. [`env.ts`](../apps/server/src/config/env.ts) and [`vite.config.ts`](../apps/web/vite.config.ts) document validation and legacy aliases in executable form. [Vite environment and mode rules](https://vite.dev/guide/env-and-mode)

```sh
npm run dev        # Vite and Node together
npm run dev:web    # Only the frontend
npm run dev:server # Only the backend
npm run lint
npm run typecheck
npm run test
npm run build      # Full build, with frontend production build variables configured
```

Use `http://localhost:5173` for the frontend and `http://localhost:3001/health` for the backend's process health. If port 5173 is occupied, Vite's strict port setting causes startup to fail. The root dev command builds contracts first. After changing contracts, rebuild them if a running consumer still sees the old interface. The server dev script loads its workspace `.env` file.

### What the checks prove

| Check                                             | What to learn from it                                                                                                                                                                            |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `lint`, `typecheck`, `build`                      | Coding rules, static types, and ability to produce artifacts with the given configuration. These do not log in a user or establish a deployed service.                                           |
| Contracts and store unit tests                    | Valid inputs, stale revisions, readiness, queue transitions, playback math and parser rules. Clock injection lets a store test advance time deterministically.                                   |
| Web tests with jsdom and Testing Library          | Component behavior, media URL lifecycle, stale sync handling, audio-element preservation on mode changes, and cat/background interactions with browser APIs stubbed where needed.                |
| Server tests with Vitest, Socket.IO and Supertest | Actual loopback request and broadcast behavior, validation, host/member restrictions and HTTP health. Realtime handler tests supply fixture room snapshots rather than relying on live Supabase. |
| Manual browser checks                             | Actual decoding, native caption display, default autoplay policies, audio/video drift, WebGL, touch, full deployment wiring and real Supabase room membership.                                   |

For a useful walkthrough, open two independent browser profiles so Supabase assigns different identities. Create and join a room, use matching files and a deliberately wrong copy, play/pause/seek from the host, then match an SRT on both devices. Add and match music, change the view while audio plays, then use the mini-player. Disconnect one browser briefly, reconnect, refresh it, and finally restart the **local** server. Observe which state returns at each step. Inspect Socket.IO events in DevTools, but avoid copying access tokens or invitation IDs into screenshots and logs. See [detailed manual checks](../TESTING.md) for existing cases and historical verification.

## 10. Production and operational limits

Cloudflare Pages serves built assets from `apps/web/dist` using `npm run build:web`. The `_redirects` file in the public directory makes direct client-side routes such as `/room/<uuid>/music` resolve to `index.html`. Vite production builds validate the required browser variables and HTTPS endpoints. The repository uses `main` for production by deployment design, and the app itself does not replace the frontend with server-rendered pages.

[`render.yaml`](../render.yaml) describes a single Node service on `main` with an HTTP `/health` check. It runs `npm ci && npm run build:server`, then starts compiled JavaScript using `npm run start --workspace @afterhours/server`. Render supplies the runtime environment. The server checks allowed web origins, validates the Supabase configuration and closes Socket.IO on termination. `/health` returns the service name and process status. It does not query Supabase or exercise the realtime flow. The [CI workflow](../.github/workflows/ci.yml) runs `npm ci`, lint, typecheck, tests and a build after pushes and pull requests. Its checked-in build step does not set the required Vite production variables, so whether it passes depends on the build inputs available in the runner. [Deployment settings and rollback](DEPLOYMENT.md)

The principal tradeoff is the single process. The system needs no shared media storage or distributed playback service, but a restart or free-tier sleep clears current video, subtitles and music state. Starting multiple independent Node instances would produce separate live maps unless the state and transport design changed. A Socket.IO fan-out adapter alone would not give separate processes a single authoritative revision counter. SQL persists room data now. Persisting playback snapshots would be a separate project with its own stale-state and media-reselection rules.

Other boundaries to keep in mind are browser codec and autoplay differences, sampled media matching rather than full-file verification, private invites whose UUID is the join credential, and no implemented chat, YouTube playback, calls or durable media history. Provider availability and build success need separate verification from the repository configuration.

## 11. How to read and change the code

### A practical reading route

1. Read `main.tsx` and `App.tsx` first. Follow the form submit into `getAck`, then `room:join` on the server, then the SQL function. Confirm which values come from the browser and which are assigned by a trusted layer.
2. Follow one `playback:command` from the playback controls to its handler in `realtime/playback.ts`, then to `PlaybackStateStore.command` and back to the decoder. Read `synchronization.test.ts` with a pencil or calculator and reproduce the clock example above.
3. Follow a music queue add through `audio.ts`, `useRoomMusic`, the contract, the event handler and `MusicStore`. Try explaining why queue ID, fingerprint, revision and sequence are four separate fields.
4. Read the subtitle parser tests alongside `SubtitleControls` to connect parsing, matching and native text tracks. Notice which state is shared and which state is specific to one device.
5. Inspect `AppBackground` and `RoomCat` once the media model is clear. Follow a route change in `SessionRoutes` to see why visual settings can change independently of the session.

### Where to start when something breaks

| Symptom                                         | First place to inspect                                                                                                     |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Form shows an auth or connection error          | Web environment and anonymous sign-in, then `connect_error`, allowed origin and server token validation                    |
| Invite opens a hosting 404                      | Static SPA rewrite in `apps/web/public/_redirects` and deployed output directory                                           |
| Room fails to join or is full                   | Error code from `room:join`, SQL migration availability, lease and capacity checks                                         |
| Guests see a selected video but cannot start it | Browser file selection, `canplay`, duration/digest match and readiness events                                              |
| Video jumps or ignores a command                | Compare media ID, revision, server session ID, projected position and local decoder time                                   |
| Music can see a queue but stays silent          | Local match and readiness, `music:sync`, autoplay and the media element's play promise                                     |
| Cover toggle unexpectedly restarts a song       | Check `MusicPlayer` keys and mount ownership. Its regression test asserts that the same audio element survives the toggle. |
| Caption timing is wrong on only one device      | Local offset, matched track and native video cue state                                                                     |
| Background is static or absent                  | Route profile, focus mode, reduced motion, visibility, WebGL2 availability and context-loss fallback                       |

### How to extend it safely

For an interface-only change, keep preferences in the browser and preserve the media element's mount lifetime. For a shared action, start at the contracts, validate it on the backend, choose the right authorization boundary, update the authoritative store and let broadcasts update clients. For a durable field, first decide who owns it and which transitions must be atomic, then use a versioned SQL migration. For every change, test the layer that owns the behavior and one realistic path through its callers. The repository's [engineering guidelines](../GUIDELINES.md) define its conventions and constraints.

If the syntax feels unfamiliar, follow one handler while reading [TypeScript's explanation of narrowing](https://www.typescriptlang.org/docs/handbook/2/narrowing.html), then trace one `useEffect` with the [React effect reference](https://react.dev/reference/react/useEffect). For realtime debugging, read [Socket.IO rooms](https://socket.io/docs/v4/rooms/) alongside `socket.join` and `io.to`. For storage changes, read [Supabase Row Level Security](https://supabase.com/docs/guides/database/postgres/row-level-security) alongside the migration's grants. These references explain the underlying tools. The repository code is the source for how Afterhours uses them.
