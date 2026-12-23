# One clock, independent decoders

[Server handlers](../../apps/server/src/realtime/playback.ts) serialize room operations. The host or a member with the relevant permission supplies intent. A canonical snapshot contains a room and media ID, position in seconds, playing flag, server timestamp, revision and authority session. See [state](../../apps/server/src/services/playback-state.ts) and [recovery](../../apps/server/src/services/playback-recovery.ts).

```mermaid
sequenceDiagram
  participant H as Host
  participant S as Server
  participant D as Snapshot RPC
  participant V as Viewer
  H->>S: Seek to 90 seconds
  S->>S: Validate membership, grants and active media
  S->>D: Compare version and save new state
  alt version accepted
    S-->>H: Acknowledge
    S-->>V: Canonical playback state
    V->>V: Project target and reconcile decoder
  else write rejected
    S->>S: Restore previous state
    S-->>H: Error
  end
  V->>S: Periodic sync with client send time
  S-->>V: Receive time, send time and room state
```

## Time and ordering

Use milliseconds for wall clocks. Let `c0` and `c3` be the client send and receive instants, `s1` and `s2` the server receive and reply instants. The midpoint assumes roughly symmetric paths. Subtracting server work avoids counting a database wait as network time.

```text
offset_ms = ((s1 - c0) + (s2 - c3)) / 2
network_ms = (c3 - c0) - (s2 - s1)
elapsed_s = max(0, client_now_ms + offset_ms - updated_at_ms) / 1000
target_s = min(end_s, anchor_s + (playing ? elapsed_s : 0))
error_s = target_s - decoder.currentTime
```

The client polls roughly every five seconds. Negative or unavailable latency samples show a dash. Diagnostics label drift using local position minus target, so a positive value there means ahead. Clocks can jump and congestion can be asymmetric.

The [pure policy](../../apps/web/src/features/playback/synchronization.ts) ignores smaller revisions within a server session and rejects an equal revision for different media. An equal revision on the same timeline can still correct drift. New authority sessions reset ordering and the component retires old sessions. Local edits, outstanding commands, wrong media and an unhydrated socket gate reconciliation.

```mermaid
stateDiagram-v2
  [*] --> Empty
  Empty --> Paused: Host selects video
  Paused --> Playing: Play
  Playing --> Paused: Pause
  Playing --> Buffering: Sustained stall in together mode
  Buffering --> Playing: Holds clear
  Buffering --> Paused: Stay paused
  Paused --> Paused: Seek
  Playing --> Playing: Seek
  Playing --> Empty: Host removes video
  Paused --> Empty: Host removes video
```

These are room states. Buffering, decoder end, autoplay blocking and seeking are local observations. The server can pause the group after a sustained stall. Independent mode leaves the other clocks running. See [buffer thresholds and hold expiry](progressive.md). A pause can stop the decoder immediately.

Once the decoder has metadata, a different target on the same source can interrupt a pending seek. The person who initiated a seek can also jump out of a wait for frames at the old position once the server accepts the command. Other buffering viewers catch up when their decoder has data. A repeated snapshot never restarts a busy seek.

| Absolute drift                | Decoder action when playing                                        |
| ----------------------------- | ------------------------------------------------------------------ |
| At most 0.25 s                | Restore 1×                                                         |
| Above 0.25 s and below 1.25 s | 1.1× behind, 0.9× ahead                                            |
| At least 1.25 s               | Seek, except when another seek would repeat measured decoder delay |

A paused decoder seeks instead of rate-correcting. A late decoder within its measured seek cost plus 1.25 s can catch up at 1.1× on the same playing revision. [Unit cases](../../apps/web/src/features/playback/synchronization.test.ts) and [browser cases](../../e2e/room-playback.spec.ts) exercise these distinctions.

## When the process dies

```mermaid
sequenceDiagram
  participant B as Browser
  participant N as New server process
  participant DB as PostgreSQL
  B->>N: Authenticate and rejoin
  N->>DB: Verify membership and load snapshot
  DB-->>N: Version and saved timeline
  N->>N: Restore media and project elapsed playing time
  N-->>B: New session and room state
  B->>B: Retire old session and check local file
  B->>N: Report local readiness
```

Host changes to playback and selected descriptors persist immediately. While playing, sync can checkpoint the projected position at most once per 30 seconds. A paused anchor stays fixed across downtime. A surviving tab can keep its File. A refreshed tab needs a fresh selection or an explicitly prepared verified copy.
