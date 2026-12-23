# Sending a film without hosting it

[Implementation map and byte layout](../TRANSFERS.md) · [State transition table](../../apps/web/src/features/transfers/state.ts) · [Browser tests](../../e2e/transfers.spec.ts)

## From a request to a channel

Rin has the room’s original. Kai can choose a matching local file or ask Rin for one. A request does not authorize a send. Rin must offer a file and Kai must accept. Selecting a different recipient creates a separate task. An existing recipient disappearing disables the send action until another person is selected.

```mermaid
sequenceDiagram
  participant A as Rin
  participant S as Socket.IO
  participant B as Kai
  A->>S: Renew room transfer lease
  B->>S: Renew room transfer lease
  B->>S: Request media ID from Rin
  S->>A: Private request
  A->>A: Choose original and hash in worker
  A->>S: Offer metadata, digest and transfer token
  S->>B: Validated private offer
  B->>B: Accept and check quota
  B->>S: Accept
  S->>A: Private acceptance
  A->>S: SDP offer if lower user ID
  S->>B: Forward to leased session
  B->>S: Answer
  S->>A: Forward answer
  A->>S: Trickle ICE candidates
  S->>B: Forward for current attempt
  B->>S: Trickle ICE candidates
  S->>A: Forward for current attempt
  A->>B: Establish ordered data channel
  A->>B: Confirm original size, block size and SHA-256
  B->>B: Recheck any saved blocks
  B->>A: Report verified starting total
  B->>A: Request missing blocks
  A->>B: Binary frames
  B->>B: Check digest, write, flush and commit
  B->>A: ACK committed data
```

SDP roles follow a deterministic ordering of authenticated IDs, independent of who sends the file. Both create negotiated stream 0. Trickle candidates travel privately through the same signaling service and wait for the matching attempt and description. STUN can discover routes. Optional TURN can carry the encrypted stream. The application server never assembles a file.

### Why an open channel can still show 0 B

The first message can reach a negotiated channel before the application handles its open event. Either event starts the accepted flows once. The receiver waits for the file identity, checks its disk and requests missing blocks. A silent identity exchange or first request triggers a retry after around ten seconds. This shorter deadline excludes disk inspection, partial blocks and writes.

The sender normally resumes when the browser reports a low send buffer. Once a second the manager also checks uploads blocked by a full buffer and wakes the scheduler if capacity has returned. Neither signal advances the verified count. That requires an acknowledgement from the receiver after verification and storage.

## What the drawer knows

Before consent, the time estimate uses a completed download from the same sender in this room session, at most an hour old. It requires three measured intervals of new committed bytes. Restored blocks, hashing and final verification are excluded. The estimate can change with network and disk conditions. A new session starts without a speed sample. The storage check includes space reserved for other active downloads.

While a channel is open, the browser samples the selected ICE pair every five seconds and after negotiation. An endpoint using a relay means TURN carries the traffic. Missing stats leave the route unknown. After 20 seconds without a new committed block the drawer distinguishes local disk work, incoming frames and silence. The sender cannot tell whether a missing acknowledgement is caused by a remote write or a network delay. Retry starts another attempt using retained checkpoints. A paused task or a checkpoint scan does not raise this warning.

## Normal and interrupted delivery

```mermaid
stateDiagram-v2
  [*] --> Hashing: Sender
  [*] --> Offered: Receiver
  Hashing --> AwaitingAcceptance
  Offered --> Rejected
  Offered --> Connecting: Accept
  AwaitingAcceptance --> Connecting
  Connecting --> Transferring
  Transferring --> Paused
  Paused --> Connecting
  Transferring --> Reconnecting
  Reconnecting --> Connecting
  Reconnecting --> WaitingForSender
  WaitingForSender --> Connecting
  Reconnecting --> WaitingForSource
  WaitingForSource --> Hashing: Reselect original
  Transferring --> Verifying
  Verifying --> Completed
  Verifying --> Failed
  Transferring --> Cancelled
  Failed --> Connecting: Retryable
```

These are representative paths. The code table lists all edges including cancellations and retry substates. Each participant pair shares a connection where possible. Transfer ID, attempt token and requested offsets distinguish simultaneous flows. The v1 frame has a fixed 48-byte header and up to 32 KiB payload, limited further by SCTP. Default verification blocks are 1 MiB. The sender pauses near 256 KiB of channel backlog. The receiver grants three blocks of credit and releases capacity after disk work. Round-robin scheduling skips blocked uploads. A second recipient consumes additional upstream bandwidth.

```mermaid
flowchart LR
  Loss[Channel lost] --> ICE[Restart ICE or rebuild]
  Reload[Page restored] --> Lease[Rejoin and renew authorization]
  Lease --> Source[Sender reselects original if needed]
  Source --> Digest{Same SHA-256 and size?}
  Digest -->|No| Source
  Digest -->|Yes| ICE
  ICE --> Recheck[Recheck persisted blocks in OPFS]
  Recheck --> Request[Request only gaps]
  Request --> Scan[Verify complete original]
  Scan -->|Match| Save[Offer Save or Prepare]
  Scan -->|Mismatch| Fail[Stop and report failure]
```

The IndexedDB manifest is a claim to verify. A crash after a flush and before the transaction can cost a block. A lost ACK after the commit need not. The receiver can finish its final disk scan without the sender. A healthy channel may outlast a signaling outage only within renewed authorization. The 20-second transfer lease renews every seven seconds. Retriable failures back off with jitter. Five unsuccessful retries without progress require action.

Keep both tabs open. Browser eviction, quota and private modes matter. On cleanup, unpinned completed records age out after seven days by default (two or thirty days are also available), accepted or paused records after two days and other phases after a day since last touch. Cleanup runs in the browser. The device library can export retained copies after leaving. Cancellation stops work, removal deletes the local record and received data. The original is never modified.

## While receiving

Choose [progressive playback](progressive.md) for a compatible offer. The decoder consumes verified ranges while the complete original is still downloading. Device library provides retention, export and reuse across rooms. Pinned copies are excluded from cleanup.
