# ADR 0007 — Private file transfers within a room

**Status** Accepted for complete files. Progressive playback is deferred.

## Context

Participants may own different local files and have different codecs, networks and storage budgets. A movie can exceed both the JavaScript heap and the available quota. The room server already authenticates members and orders playback. Sending file bytes through an application server would change the privacy, storage and bandwidth model.

## Decision

Keep Socket.IO authoritative for membership and private signaling. Use one native ordered, reliable RTCDataChannel per active participant pair. A receiver grants bounded, block-aligned requests after accepting a named offer. WebRTC handles packet reliability. Application acknowledgements identify verified local commits. No new database table or global React store is needed.

The original's size and incremental SHA-256 identify it across refreshes. Keep each disk copy in a browser-private directory under a local random name. Flush before persisting each block index and hash in IndexedDB. Recheck saved blocks on restart and the entire received original before completion. Explicit preparation passes a disk-backed File to the existing media paths. A local playback conversion never becomes the transfer identity.

## Alternatives and consequences

- Whole-file buffers and a final concatenation would make browser memory proportional to the movie size. A worker and OPFS require a secure context, supported APIs and free disk space.
- An upload service would make a sender's continued presence unnecessary but would put media on a server. Both peers must keep the application open here. After a sender refresh, they must reselect the original.
- Platform Web Crypto digests individual blocks. Incremental full-file SHA-256 uses the existing locked MIT-licensed @noble/hashes library inside a worker. The full preflight pass delays an offer but enables wrong-file rejection before any resumed payload.
- Direct ICE may fail across NATs. Optional TURN relays encrypted packets and costs bandwidth. Room authorization is renewed during transfer. Two malicious clients could communicate outside Afterhours once they have established their own connection.
- Revisit the protocol if larger rooms, multi-source distribution, signed manifests, or seek-driven delivery become necessary. See [the transfer design](../TRANSFERS.md).
