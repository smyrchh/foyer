# Watching an accepted transfer

Choose **Share video** for a room selection. Pick one recipient or **Everyone here**. Rooms have two other seats at most. Requests still require sender action. Each person decides how to receive the offer. **Download only** keeps the existing verification workflow. **Watch while downloading** starts preparation. **Join playback** becomes available when the decoder, timeline and committed bytes satisfy the gate.

Desktop Chromium is the initial target. Use an ordinary fast-start MP4 with one AVC video track and one AAC audio track. The [reader](../../apps/web/src/features/playback/engine/progressive.ts) checks the leading file type and bounded box lengths, looks for a movie header within the first 16 MiB and 32 boxes, and checks tracks, duration, browser support and matching samples. Tail-indexed MP4, multiple audio tracks and MKV should use full delivery. Embedded captions require a complete local file. External subtitles still use the shared subtitle descriptor and local rendering.

```mermaid
flowchart LR
  D[Receiver credits] --> W[Verify block and flush OPFS]
  W --> I[Commit IndexedDB]
  I --> A[ACK and release credit]
  I --> R[Verified ranges]
  R --> C[Mediabunny CustomSource]
  C --> F[Copy AVC and AAC into fragmented MP4]
  F --> M[MSE SourceBuffer]
  M --> G[Admission and decoder]
  G --> P[Follow room clock]
  C -->|Missing span| D
  I -->|All blocks| V[Ordered SHA-256 scan]
  V -->|Match| L[Device library]
```

## Reads and seeking

[CustomSource](../../apps/web/src/features/playback/engine/range-source.ts) uses an 8 MiB reader cache and streams reads of at most 256 KiB. Metadata, the first and last samples, then decoder demand take priority over sequential background completion. Active requests are served in insertion order. There is no network preemption of already credited blocks. A new unbuffered seek terminates the old conversion worker and aborts its range waits. The next worker finds a preceding key packet, remuxes from there and applies its timestamp offset. The MSE pump waits for append completion and evicts old media. Its progressive high watermark is 68 seconds, so actual memory varies with bitrate, keyframe spacing and browser quotas.

A paused or disconnected transfer can feed already appended video. Reads wait for a replacement Download and revalidated checkpoints. The final disk scan permits positional reads between hash operations. Once verified, the same reader uses bounded slices of the completed OPFS file. It never assigns an incomplete file to a video element. Refresh restores transfer checkpoints, but requires fresh playback admission. Keep both tabs open. Source reselection requires the full original hash.

## Admission and coordinated stalls

[Thresholds](../../apps/web/src/features/playback/engine/admission.ts) are tuning defaults. A receiver needs at least min(5% of bytes, 128 MiB), decoder readiness at HAVE_FUTURE_DATA or better and a contiguous buffered interval at the intended timestamp. The rate estimate uses committed bytes and an exponential moving average. Divide it by original bytes per second of duration. Above 1.35×, target 30 seconds. While uncertain or marginal, target 45. Below 1×, warn and target 60. Clamp to remaining duration with a small end tolerance. A verified complete original needs only a second or the remaining tail. This estimates average consumption. Variable bitrate, keyframes, disk contention and decoder cost can invalidate a time estimate.

After admission, the initial gate stays open. Warn below ten playable seconds. A stall below four seconds or an unready decoder lasting roughly 1.4 seconds triggers a report. The default policy pauses the authoritative clock. Recovery requires 24 seconds or the playable tail and a stable decoder for about 650 ms. Ordinary local playback uses decoder readiness alone. The independent policy keeps the room moving. Sync can correct a recovered viewer.

Reports include room, media, process and revision. Only online, ready viewers can hold playback. Holds renew every five seconds and expire after 15 seconds without renewal. The next report or sync prunes stale holds. **Stay paused** cancels automatic resume. A backend restart during a hold restores a safe pause. A new explicit transport command supersedes prior holds.

## Integrity cost

Each offer needs a full SHA-256 identity before the first block can move. Simultaneous offers of the same File object share an in-flight worker scan. Cancelling one recipient removes only that listener. Cancelling the last stops the worker. A new file selection requires a new digest, even if its name, timestamp and sampled fingerprint agree. This adds startup latency for large originals.

Blocks can arrive out of order, especially after seeking or resuming. Hashing them in arrival order would produce a different digest. The receiver verifies each block, then scans the stored original in byte order. That final read also detects disk damage. A saved incremental prefix could reduce the last pass, but would require revalidating that prefix after crashes and detecting later changes to its storage. This implementation keeps the scan and permits bounded reads during verification. Neither the sampled match nor the sender-provided hashes establish trust in the contents.

## Storage

The library is scoped to the authenticated user and browser origin. A matching fingerprint suggests a candidate. Opening a retained transfer verifies SHA-256 and the media handler checks the selection. Original external files are never deleted. Unpinned completed files can expire after 2, 7 (default) or 30 days without use. Keeping a file excludes it from application cleanup. Browser eviction or clearing site data can still remove it. Storage estimates cover the entire origin. File totals describe this user's downloaded data and measurable remux files. Incomplete usage counts committed extents to avoid treating sparse holes as data. Export irreplaceable media.

Shared Web Locks protect copies opened in a room until leaving that room, conservatively including files no longer selected. A preview holds a lock until closed. Transfers lock their user and room. At startup, abandoned transfers and old unlocked temporary remuxes become eligible for cleanup. Room history removal does not touch browser storage.
