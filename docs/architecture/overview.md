# Where the bytes go

[Documentation](../README.md) / Architecture

A pair of viewers can watch together without sending each other any video. Each tab runs its own decoder. A small server message tells both decoders which timeline to follow. Someone without a matching file can request a separate, consent-based transfer.

```mermaid
flowchart LR
  subgraph Browser
    App[React and Router] --> Player[Video and music controllers]
    Player --> Engine[Mediabunny and media APIs]
    File[Selected File] --> Engine
    File --> Worker[Transfer workers]
    Worker <--> Disk[OPFS and IndexedDB]
    Disk -->|Verified File on request| Engine
    App --> Manager[Room transfer manager]
    Manager --> Worker
  end
  App -->|Anonymous session| Auth[Supabase Auth]
  App <-->|Playback and presence| Node[Express and Socket.IO]
  Manager <-->|Private signals| Node
  Node -->|Verify token| Auth
  Node -->|Server RPC| DB[(PostgreSQL)]
  Manager <-->|RTCDataChannel| Peer[Second browser]
```

## Ownership

| Change                               | Authority                                          | What survives a restart                                                                     |
| ------------------------------------ | -------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Room admission, lease, host          | PostgreSQL through the room service                | Unexpired rows, subject to lease reconciliation                                             |
| Video, captions and timeline         | Node orders commands and saves versioned snapshots | Selected metadata, timeline and revisions                                                   |
| Online status, media readiness       | Current sockets and reported decoder state         | Rejoin and report again                                                                     |
| Music queue and listening clock      | Server process and persistent-room music JSON      | Temporary queues reset. Persistent rooms restore tracks, ordering, position and repeat mode |
| Transfer consent and verified ranges | Each browser, scoped to room and identity          | Local manifests and blocks while retained                                                   |
| Volume, decoder, subtitle rendering  | Browser                                            | Preferences where stored. File handles must be restored separately                          |

[App.tsx](../../apps/web/src/App.tsx) owns routing and the joined socket. The [entry hook](../../apps/web/src/features/rooms/connection.ts) imports authentication on demand. Watch stays mounted behind Music. A single music controller can render into the room outlet. The [transfer provider](../../apps/web/src/features/transfers/integration.tsx) keys its manager by room and user, allowing the socket to change independently. A transfer finishing never issues a play command.

The shared [contracts](../../packages/contracts/src/index.ts) cover application events. The binary channel has its own decoder. Server [handlers](../../apps/server/src/realtime) authenticate and dispatch. [Services](../../apps/server/src/services) order mutations and isolate Supabase access. There is one live authority per deployment. Snapshot version checks alone cannot coordinate broadcasts between multiple Node replicas.

Continue with [room admission](room-lifecycle.md), [clock math](playback-sync.md), [file delivery](p2p-transfer.md) or the [deployment map](../deployment/overview.md).
