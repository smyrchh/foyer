# ADR 0009 · Room lifetime and partial media

## Decision

Keep three lifetimes independent. A Supabase user can retain a membership between sessions. A live lease occupies one of three seats. A device owns a particular original or its partial download. Choosing a new host affects the live session only.

Temporary rooms retain their previous lifecycle. A persistent room has an owner, a rotating invitation, a durable queue and bounded media history. The last online departure freezes the clock under the room lock. After an unclean shutdown we can bound the stopping time by lease expiry, but cannot reconstruct the last decoded frame. An explicit pause always wins over automatic buffer recovery.

For partial playback use a verified original as input to the existing browser remuxer. Preserve the room's media ID and the transfer's full SHA-256 independently of the MSE representation. Use the existing ordered data channel and receiver credits. Seeking changes the order of missing blocks, without changing committed coverage. Finishing the original preserves the active MediaSource.

## Consequences

- A permanent account can later link to the existing authenticated user ID. A new anonymous identity has no automatic right to old rooms. Losing the owner's session can strand a persistent room.
- The service holds metadata, including names and hashes of persistent-room offers. A room member can learn about an offer made to a different member. Authorization and consent to receive bytes remain individual.
- A server-side library would improve availability but would require storing the media or running a permanent sender. Here, a person with the original or a verified device copy needs to be available.
- Sender-side preparation would add a second identity, representation negotiation and caching. Receiver-side remuxing costs local CPU but preserves identical originals and independent decoders.
- Progressive viewing explicitly accepts the risk of decoding before whole-file verification. A sender supplies the block digests. They detect corruption, and cannot establish safety or provenance. Full verification still gates export and retained-copy reuse.

See the [implementation and limits](../architecture/progressive.md) and [migration](../../supabase/migrations/20261221084204_durable_rooms.sql).
