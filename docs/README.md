# Inside Foyer

[Watch two browsers](demo.md) · [Get a local room](development/setup.md) · [Run the checks](development/testing.md) · [Diagnose a problem](troubleshooting/common-issues.md)

## Follow a session

1. [System boundaries](architecture/overview.md) maps the two network paths and the state each process owns.
2. [Room lifecycle](architecture/room-lifecycle.md) follows the invite, anonymous identity, lease and host succession.
3. [Media pipeline](architecture/media-pipeline.md) traces matching, decoding, local conversion and captions.
4. [Peer transfer](architecture/p2p-transfer.md) follows an offer through connection loss and recovery.
5. [Playback synchronization](architecture/playback-sync.md) works through the clock equations, seek decisions and server restart.
6. [Database](architecture/database.md) maps tables, grants, RPCs and transaction boundaries.
7. [Security](architecture/security.md) describes trust, metadata and resource limits.

See [progressive playback](architecture/progressive.md) and [ADR 0009](decisions/0009-durable-membership-and-progressive-originals.md) for verified reads, personal storage and the room lifetime model.

## References

- [Main architecture reference](../ARCHITECTURE.md) and [product behavior](../FEATURES.md)
- [Media engine details](MEDIA_ENGINE.md) and [transfer wire format](TRANSFERS.md)
- [Deployment topology](deployment/overview.md), [production setup](deployment/production.md), [WebRTC TURN](deployment/webrtc-turn.md) and [operator runbook](DEPLOYMENT.md)
- [Single-instance operating model](operations/single-instance.md) and [TURN usage and budget alerts](operations/turn-usage.md)
- [AI and contributor guidelines](ai/GUIDELINES.md)
- [Measurements](development/measurements.md) and [manual tests](../TESTING.md)
- [Review notes and before/after gallery](review.md)
- [Contribution guide](../CONTRIBUTING.md) and [security reporting](../SECURITY.md)

## Decisions

The original records preserve proposals from their time. For current behavior use the implementation guides above.

[0001 Frontend](decisions/0001-frontend.md) · [0002 Hybrid backend](decisions/0002-hybrid-backend.md) · [0003 Authority](decisions/0003-state-authority.md) · [0004 Persistence](decisions/0004-persistence.md) · [0005 Workspaces](decisions/0005-monorepo.md) · [0006 Deployment](decisions/0006-deployment.md) · [0007 File transfers](decisions/0007-peer-file-transfers.md) · [0008 Entry and decoder policy](decisions/0008-session-and-decoder-boundaries.md)
