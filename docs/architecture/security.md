# Trust boundaries

| Boundary | Controls | Residual exposure |
| --- | --- | --- |
| Browser to application | Supabase token verification, origin configuration, authenticated socket identity, bounded schemas | Display names are user chosen. A leaked invite can admit someone to an available seat. |
| Socket to room | Live membership, action-specific grants and owner-only security changes, explicit leases for transfer peers | A stolen active session can act as that user. |
| Node to PostgreSQL | Server-only key, RPC role restrictions, room locks and version checks | Protect the server process and backups. Expiry alone does not delete records. |
| Peer to peer | Browser WebRTC transport, offer consent, framed ranges and checksums | A malicious peer can send harmful content and a matching hash. |
| Browser storage | Opaque OPFS names, IndexedDB records, Web Locks, explicit export | Same-origin scripts and people with device access are inside this boundary. |

The application handles usernames, room and participant IDs, media and subtitle descriptors, readiness and commands. The signaling service can see an offered filename, size and digest, SDP and ICE addresses. The private signaling envelope is addressed to one peer. Persistent rooms retain the last 20 distinct offer descriptors, including filenames and hashes, visible to other members. SDP and candidates stay out of room history. A direct connection can disclose IP addresses. A TURN operator sees endpoints and traffic volume. The public page also requests a web font from Google. Do not paste real invite links, traces, file paths or candidate strings into reports.

[Room and playback budgets](../../apps/server/src/realtime/rate-limit.ts) are separate rolling windows of 30 and 60 operations per identity per minute respectively. Each map admits 4,096 live identities and rejects new ones at capacity until entries expire. These limits apply within a process. They do not prevent distributed abuse or anonymous account churn. [Transfer signaling](../../apps/server/src/realtime/transfers.ts) adds its own limits on leases, offers, candidates, pending work and payload bytes. Use relay-side allocation limits too.

Keep server secrets out of all `VITE_` values. The browser receives only temporary TURN credentials when configured. The worker checks block extents, digests and writes before recording progress. Browser quota estimates can be stale. A received file is never opened automatically. Export uses a sanitized name and adds a download suffix to unrecognized extensions. Treat every export as untrusted.

See [private reporting](../../SECURITY.md), [operational setup](../deployment/overview.md) and [protocol limits](../TRANSFERS.md).
