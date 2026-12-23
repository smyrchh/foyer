# Room file transfers

## Implementation map

| Responsibility                   | Implementation                                                                                                                                                                                                                                                  |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wire contracts and authorization | [Shared Zod schemas](../packages/contracts/src/transfers.ts), [private server handlers](../apps/server/src/realtime/transfers.ts)                                                                                                                               |
| Authenticated presence and ICE   | [Signaling](../apps/web/src/features/transfers/signaling.ts), [participant pair](../apps/web/src/features/transfers/peer.ts)                                                                                                                                    |
| Framing, credits and fairness    | [Codec](../apps/web/src/features/transfers/protocol.ts), [upload and download](../apps/web/src/features/transfers/flow.ts), [scheduler](../apps/web/src/features/transfers/scheduler.ts)                                                                        |
| Disk and recovery                | [Storage worker](../apps/web/src/features/transfers/disk.worker.ts), [integrity](../apps/web/src/features/transfers/integrity.ts), [manifests](../apps/web/src/features/transfers/manifest.ts), [verified ranges](../apps/web/src/features/transfers/ranges.ts) |
| Room lifetime and controls       | [Manager](../apps/web/src/features/transfers/manager.ts), [state transitions](../apps/web/src/features/transfers/state.ts), [media bindings](../apps/web/src/features/transfers/integration.tsx), [drawer](../apps/web/src/features/transfers/Drawer.tsx)       |
| Reproduction                     | [Browser tests](../e2e/transfers.spec.ts), [benchmark probe](../e2e/transfer-probe.ts), [test and device checklist](../TESTING.md#resumable-transfers)                                                                                                          |

## From selection to playback

1. The React provider in `SessionRoutes` creates one manager per room and authenticated user. A renewed token can replace its Socket.IO client. Switching Watch and Music changes the view while the manager stays mounted. Each manager holds a Web Lock for that identity and room. A second tab cannot compete for the same partial files.
2. The manager probes WebRTC, secure storage, workers, downloads and an actual OPFS synchronous handle. It restores the user's manifests before advertising availability. The media catalog publishes only IDs of locally matched room selections. A request lets the owner choose whether to offer a file. An owner may also select a recipient and a file directly. No local filesystem path enters signaling.
3. A worker reads the original File in 1 MiB slices and computes incremental SHA-256. The sender saves an outgoing manifest, then offers the name, size, hash, verification block size and optional room media reference privately. This is a full pass before the first byte is sent. The sampled Watch or Music fingerprint remains a matching hint.
4. Accept checks storage and records consent. A declined offer opens no connection. The smaller authenticated user ID is the only SDP offerer, including during restarts. Both sides create negotiated stream 0 with reliable ordered delivery. Simultaneous transfers can share the connection. ICE candidates are queued by negotiation attempt until descriptions are usable. Connection setup has an 18-second deadline. A sustained disconnect triggers ICE restart, then a fresh peer if necessary.
5. The sender confirms the original identity over the channel. The receiver opens its private file, checks saved block hashes against bytes actually on disk and drops invalid checkpoints. It reports its restored total and requests missing blocks. Each recipient has an independent credit window. Reads start only on demand. The scheduler visits runnable uploads in rounds and yields after a bounded batch. A pending read or a full send buffer skips only that lane.
6. The receiver assembles at most one partial block per transfer and transfers completed buffers to its disk worker. It checks SHA-256, checks the exact write count and flushes. Then one IndexedDB transaction with strict durability saves the block record and touches the manifest. Only a committed transaction advances progress and releases a credit. Interrupted bytes can be overwritten. The original is never opened for writing.
7. Once every index is committed the worker reads the original in order, checks every block again, checks the disk length and calculates the full SHA-256. A wrong original fails closed. Only a match can record completion. An explicit Save or Prepare action obtains an OPFS-backed File, checks its identity and passes it to a download or the current matching media handler. No automatic navigation, preview, extraction or execution takes place.

### Example of recovery

Suppose a receiver has flushed and committed blocks 0, 1 and 3 of a 5 MiB file. Its verified total is 3 MiB and its contiguous prefix is 2 MiB. If block 2 was in memory at disconnect, it has no durable checkpoint. On reconnection the worker rechecks the three recorded blocks. If they match, the receiver reports the 3 MiB initial total and asks for blocks 2 and 4. If block 1 changed, it discards only that checkpoint, reports 2 MiB and also requests block 1. The sender uses each requested offset independently of the total.

## Trust and signaling

The server verifies the Supabase token at connection time. `transfer:lease` requires the active joined socket and a fresh open-room membership snapshot. It binds a random page session to the server-derived user. A client renews every seven seconds. A peer announcement carries a member ID, room, page session and remaining lease duration. Signaling targets a specific leased socket, checks both participants against a current snapshot and validates the exact version, source session, destination session and increasing sequence. Requests already waiting on the same snapshot may share that read. Persistent rooms retain up to 20 file descriptors including hashes. Transfer manifests, queues and bytes stay on devices.

The server accepts at most 300 signals, 40 requests/offers, 24 lease calls and 12 ICE configuration calls per authenticated identity per minute in one process. Pending signaling is capped at 64 per socket. The rolling set of fixed windows has a 4,096-identity cap. Signaling has a 24 KiB encoded limit, 16 KiB SDP string limit and 1,024-character ICE candidate limit. The Socket.IO transport has a separate 192 KiB per-message limit. Application files use the browser's [encrypted data channel](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Using_data_channels). The signaling service sees metadata, SDP and ICE information in transit. Direct peers can learn network addresses. Avoid recording socket payloads or browser traces containing private sessions. A checksum establishes consistency with a peer's claim. It gives no safety guarantee for an untrusted file.

## Binary format v1

All integers are big endian. A channel message is exactly one frame. A fixed 48-byte header precedes zero to 32,768 bytes. Unknown versions and kinds fail parsing. Before allocation the receiver validates transfer context, requested index, exact natural extent including the short last block, running cursor and payload length. New offers use fresh attempt tokens. The transfer UUID remains stable.

| Bytes       | Meaning                                                             |
| ----------- | ------------------------------------------------------------------- |
| 0–1         | Magic 0x4148                                                        |
| 2, 3        | Version, kind                                                       |
| 4–19, 20–35 | Transfer UUID, offer token, each 16 bytes                           |
| 36–43       | Unsigned byte offset or committed total, checked for a safe integer |
| 44–47       | Length or acknowledgement index field                               |

| Kind              | Offset, length and payload                                                                    |
| ----------------- | --------------------------------------------------------------------------------------------- |
| 0 ready           | Original size, block size, full 32-byte SHA-256                                               |
| 1 want            | Start and length of a missing verification block                                              |
| 2 block           | Same extent plus its 32-byte SHA-256                                                          |
| 3 data            | Absolute start, exact payload length and bytes                                                |
| 4 ack             | Committed byte total, index plus one. Zero index field establishes the initial restored total |
| 5 retry           | Exact outstanding extent after a block digest failure. Two retries maximum                    |
| 6 complete        | Verified original size, zero                                                                  |
| 7 pause, 8 cancel | Stop this transfer. Socket coordination also works before the channel opens                   |

The sender limits payload to the smaller of the configured frame and [SCTP maxMessageSize](https://www.w3.org/TR/webrtc/#dom-rtcsctptransport-maxmessagesize) minus header overhead. Backpressure limits queued transport data. A low buffer wakes the scheduler. An empty buffer never means delivery. The receiver independently caps requested, assembling and committing blocks. A blocked receiver stops granting new work until a write finishes. Other peers can keep sending. A request for an arbitrary span expands to its covering verification blocks. v1 schedules whole blocks only.

## State transitions and recovery

`state.ts` is the transition table. A transfer has a stable identity and an attempt-specific token. A peer connection has a separate negotiation attempt. Cancelled work loses its generation so late callbacks cannot update the current transfer.

| Current state                  | Usual next states and actions                                                                                                                                                                 |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hashing                        | Awaiting acceptance on first read, connecting on valid reselection, waiting for source file on read or identity failure                                                                       |
| Offered                        | Accept and connect, reject, or cancel. Insufficient storage gives a retryable failure                                                                                                         |
| Awaiting acceptance            | Connecting, rejected, reconnecting or failed after no response                                                                                                                                |
| Connecting                     | Transferring on an open channel, reconnecting on timeout                                                                                                                                      |
| Transferring                   | Verifying after all committed bytes, paused by either side, reconnecting on loss, failed on storage or protocol error                                                                         |
| Paused                         | Resume by renewing the offer or waiting for the sender. Local pause blocks automatic resume                                                                                                   |
| Reconnecting                   | Retry negotiation or wait for room authorization. Backoff starts at 500 ms, doubles with 20% jitter and is capped at 16 s before jitter. Five retries without progress require explicit retry |
| Waiting for sender             | Resume when the sender returns with the original                                                                                                                                              |
| Waiting for source file        | Reselect and hash the original. A different size or full digest cannot continue the transfer                                                                                                  |
| Verifying                      | The local final scan can finish without the sender. Complete on a match, fail on corruption, pause or cancel at the user’s request                                                            |
| Failed                         | Retry quota, storage or network failures. A terminal protocol or integrity failure is persisted and blocks automatic resumption. Remove it and start a new offer                              |
| Completed, rejected, cancelled | Terminal. Remove locally. Only completed incoming copies support export                                                                                                                       |

A local cancel is available during active work including hashing, writing and verifying. Pausing preserves commitments. A crash before the flush leaves no valid checkpoint. A crash after flush but before commit can require the block again. If the ACK alone is lost, recovery finds the committed block. OPFS can be truncated or evicted independently, so length and block hashes are checked on resume. Losing both stores loses local consent and progress. A new offer requires consent again.

A nonresponsive offer times out after three minutes. A stalled transfer normally times out after 45 seconds. While awaiting a peer’s full scan, the sender allows at least a minute and budgets 250 ms per MiB. A local scan reports activity as it reads.

An open channel can outlive a Socket.IO disconnect within the 20-second authorization window. Rejoining with the same account and page session preserves a healthy channel. A refresh creates a new session and retires the previous connection. A sender's File never persists. If both pages restart, the receiver restores accepted metadata and the sender reselects. Host transfer has no ownership effect. Explicit removal, loss of membership, room closure or expired authorization stops communication. Rejoining requires current membership. An expired room cannot be resumed in another room. Start a new authorized offer there. No background service continues after closure.

## Storage and performance boundaries

The feature requires a secure context, WebRTC, Web Crypto, module workers, writable OPFS with synchronous access handles, storage estimation, IndexedDB, Web Locks and browser downloads. A disposable file probe checks actual handle acquisition. If the capability check fails, the drawer explains the missing requirements and the browser does not advertise a transfer session. Watch and Music can still use their ordinary local file pickers. A successful probe does not reserve storage or guarantee that a large download can be saved.

Only the dedicated transfer directory and IndexedDB database are used. The manifest stores owner, room, peer, direction, UUIDs, protocol, phase, creation/last-touch times, size, name, digest, block size and optional association. Each block record maps its local key and index to a digest. The index and size determine the committed half-open range exactly. Storage estimates are advisory. A failed write, flush or transaction must not advance progress. [OPFS synchronous access](https://developer.mozilla.org/en-US/docs/Web/API/FileSystemSyncAccessHandle) runs in a dedicated worker.

Expiry runs on transfer subsystem startup. Unpinned completed records expire after seven days without use by default (two or thirty days are also available), accepted or paused records after two days, and pending, rejected, cancelled or terminally failed records after one day. Orphaned transfer files older than one day are eligible for deletion. These are cleanup thresholds, not durability guarantees. The browser can evict earlier and no cleanup runs while it is closed. Remove deletes the local transfer record and receiver disk file. A separately exported file stays on the device. Device library also offers export outside the original room.

Defaults are four live tasks, 32 history entries per room, a 32 GiB per-file limit with a 64 GiB protocol ceiling, three receiver credits, 1 MiB blocks, 32 KiB frames and a 256 KiB send watermark with half that for waking. Larger windows hide round trips and disk latency but increase retained data and the maximum interrupted tail. For a compliant sender the default receiver budget is three logical blocks per transfer plus bounded scratch space and browser queues. An upload holds one read block plus channel buffers. Index metadata grows with block count. These bounds do not constrain native WebRTC, media decoder, OS or browser caches. See the [watermark comparison procedure](../TESTING.md#watermark-comparison). Progress notifications are coalesced at roughly 10 Hz. Rate is a smoothed committed-byte delta. ETA requires four successive positive rate samples and excludes the final disk verification pass.

## Range-driven playback

[Progressive playback](architecture/progressive.md) documents the running MP4 path, seek cancellation, startup gate and coordinated buffering. A future MKV path needs reliable SeekHead, Tracks, Cues and Cluster access. Missing indexes can require costly scans.
