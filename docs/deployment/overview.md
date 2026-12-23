# Deployment topology

```mermaid
flowchart TD
  Repo[Repository] -->|Vite build| Pages[Cloudflare Pages]
  Repo -->|Server workspace| Render[Render Node web service]
  Pages -->|Static files over HTTPS| Browser[Browser]
  Browser -->|Anonymous authentication| Auth[Supabase Auth]
  Browser <-->|Socket.IO over HTTPS or WSS| Render
  Render -->|Check token| Auth
  Render -->|Server RPC| Postgres[(Supabase PostgreSQL)]
  Browser <-->|Direct WebRTC| Peer[Peer]
  Browser <-->|Optional relay| Turn[TURN]
  Turn <--> Peer
```

[Production setup](production.md) · [WebRTC TURN](webrtc-turn.md) · [Single-instance model](../operations/single-instance.md) · [Render blueprint](../../render.yaml) · [Environment reference](../../.env.example)

Build the web workspace from the repository root with `npm run build:web` and publish `apps/web/dist`. Use public HTTPS Supabase and socket URLs and the publishable key. Confirm SPA fallback on both `/r/:code` and `/room/:roomId/music`. Changing Vite settings requires a rebuild.

Render builds the server workspace, listens on the assigned port and serves `/health`. Supply the exact HTTPS frontend origin in `WEB_ORIGIN`, the matching Supabase URL and server secret. Use a single live instance. A rolling restart can interrupt sockets and clears the music queue. PostgreSQL recovery requires the complete migration chain. The room default rename adds a new migration; inspect [production instructions](production.md) before any database change.

## Connectivity checklist

1. Configure server `STUN_URLS` for discovery beyond a LAN. Empty settings give no external ICE service. Direct connections can still fail behind restrictive NATs.
2. [Configure a relay on Node](../DEPLOYMENT.md#server-configuration) using Cloudflare Realtime (`TURN_KEY_ID` and `TURN_KEY_API_TOKEN`) or coturn (`TURN_URLS` and `TURN_SECRET`). The authenticated, rate-limited `transfer:ice` socket request returns temporary credentials. Keep `TURN_RELAY_ONLY=false` to allow direct connections. Set relay bandwidth and allocation quotas separately.
3. Check the chosen route in the drawer. Attempt direct and forced-relay tests on disposable infrastructure. Two recipients require two outbound copies. Relaying incurs additional traffic and potential costs. Browser storage quota and worker performance can limit throughput.
4. Before releasing, test invite reloads, token refresh, room restoration, export, mobile controls and playback on separate networks. Monitor errors by category. Exclude raw signaling, names, invite links and secrets from telemetry.

An HTTP health response verifies process reachability only. Validate a full room join and an accepted transfer separately. Use [troubleshooting](../troubleshooting/common-issues.md) for failure isolation.
