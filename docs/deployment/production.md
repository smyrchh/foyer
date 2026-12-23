# Production deployment

This describes the current repository configuration. It does not apply
settings or run migrations. Current infrastructure is Cloudflare Pages for the
Vite client, one Render Web Service for Node/Socket.IO, and Supabase Auth plus
PostgreSQL.

## Cloudflare Pages

- Repository: `smyrchh/foyer`.
- Production branch: `main`.
- Root directory: repository root (`/`).
- Framework preset: Vite (or None; the explicit command below is authoritative).
- Build command: `npm run build:web`.
- Build output directory: `apps/web/dist` (relative to repository root).
- Node version: `22.23.4` (set `NODE_VERSION=22.23.4` in build environment).
- Build variables:
  - `VITE_SUPABASE_URL`: hosted project URL.
  - `VITE_SUPABASE_PUBLISHABLE_KEY`: Supabase publishable/anon key. This value
    is public in the browser bundle.
  - `VITE_SOCKET_URL`: currently `https://afterhours-api-ws9s.onrender.com`;
    use the Render HTTPS origin without a path.
- Never add `SUPABASE_SECRET_KEY`, TURN credentials or other server secrets to
  Pages variables with a `VITE_` prefix.

The current Pages URL used by the project is `https://foyer-bt0.pages.dev/`.
Set the Pages project custom domain separately if you choose one, then set the
same exact origin in Render's `WEB_ORIGIN`. DNS for a custom domain must point
to the Pages project using the targets Cloudflare shows in its Custom Domains
setup. Keep the Pages hostname during the transition until the custom domain
and API CORS settings are verified.

The deployed API hostname still uses the old `afterhours-api-ws9s` Render
service name. Its live polling handshake currently returns
`Access-Control-Allow-Origin: https://foyer-bt0.pages.dev`, and `/health`
returns 200. If you rename the Render service, update `VITE_SOCKET_URL` in
Pages and rebuild; verify the new API before removing the old service.

## Render

`render.yaml` defines one **Web Service**, Node runtime, root directory `.`,
free plan, `main` branch, build command `npm ci --include=dev && npm run
build:server`, start command `npm run start --workspace apps/server`, and
health-check path `/health`. Keep a single instance: see
[the in-memory state model](../operations/single-instance.md). The service
binds `0.0.0.0:$PORT`.

Set the following service environment values:

| Variable                                                   | Value / handling                                                                                                                                |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_VERSION`                                             | `22.23.4`                                                                                                                                       |
| `NODE_ENV`                                                 | `production`                                                                                                                                    |
| `WEB_ORIGIN`                                               | Exact HTTPS Pages origin, e.g. `https://foyer-bt0.pages.dev`; comma-separate only explicitly approved extra origins. No path or trailing slash. |
| `SUPABASE_URL`                                             | Same hosted project URL as Pages.                                                                                                               |
| `SUPABASE_SECRET_KEY`                                      | Server-only Supabase secret/service key. Store as a Render secret; never expose to Pages.                                                       |
| `PORT`                                                     | Supplied by Render. Do not hard-code a port.                                                                                                    |
| `TURN_KEY_ID`, `TURN_KEY_API_TOKEN`                        | Optional managed TURN credentials; both server-only. See [WebRTC TURN](webrtc-turn.md).                                                         |
| `STUN_URLS`, `TURN_URLS`, `TURN_SECRET`, `TURN_RELAY_ONLY` | Optional server-side ICE configuration; use a single provider mode as documented.                                                               |

For optional monitoring, follow [TURN usage and cost warnings](../operations/turn-usage.md). Only the server reads the account ID, analytics token, billing day, egress budget and thresholds.

Render's HTTPS edge terminates TLS and forwards HTTP internally. The Node
service currently does not enable broad Express `trust proxy`; rate limiting
uses the validated Cloudflare client IP header for this Render topology and
falls back conservatively if absent. Do not add a proxy in front of Render
without revisiting that assumption. See [Render Web Services](https://render.com/docs/web-services)
and [Cloudflare HTTP headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/)
for the documented ingress and client-address header.

Free instances may sleep when idle and take time to wake. An initial
`/health`/Socket.IO delay is not evidence of a broken room; wait, retry, and
inspect Render logs if the health endpoint stays unavailable.

## Supabase

- Use the production project's HTTPS URL and public publishable/anon key in
  Pages, and the matching server secret key in Render.
- Enable anonymous sign-ins in Auth; no mandatory account is required.
- Set the Auth Site URL and allowed redirect origins to the Pages/custom
  domain actually used. Keep local development origins out of production
  unless they are deliberately needed.
- Review Auth rate limits and email/anonymous settings in the dashboard.
- Keep the service secret on Render. Review the [RPC grants and RLS policies](../architecture/database.md) before changing database access.

### Safe migration procedure

Compare the linked project with the production dashboard, the public Pages Supabase URL and the Render project. Stop on any mismatch. The following checks use the Supabase CLI 3.6 remote flags. The local test initializes a disposable database and runs every migration plus the room RPC assertions.

```sh
npm run test:database
npx supabase migration list --remote
npx supabase db push --remote --skip-vault --dry-run
```

If both histories match and the preview is empty, stop here. Version `20261223000000` sets the default name for newly inserted rooms. It leaves existing names and memberships intact.

Before any pending change, review the exact SQL and the old and new server versions together. Confirm a recent restorable backup or recovery point in the dashboard. If unavailable, arrange an encrypted logical backup outside the repository covering roles, schema, application data and required Auth identities. Test the restore in an isolated project, including grants, memberships and playback. Record the recovery timestamp and decide how to reconcile later writes. A migration history is not a data backup.

Obtain explicit approval for the specific project, pending versions and recovery plan. Only then run `npx supabase db push --remote --skip-vault` if the preview still matches. Never reset production or edit an applied migration. Recheck history, API health, service-role RPC execution, denial of direct anonymous and authenticated RPC calls, and RLS. With authorized test users, verify creation, two-device join, playback, final departure and paused persistent-room recovery. For a default-only regression use a new reviewed migration to restore the prior default. For data loss, pause writes and follow the rehearsed restore plan with operator approval.

## Friend-to-friend playback check

This is synchronized local playback, not a server stream or P2P transfer:

1. Deploy the same frontend and server versions. Open the Pages URL and wait
   for the room server to connect.
2. Create a room and send the invitation URL to a friend.
3. Have them open it from a different device/network and join.
4. Both select their own local copy. Foyer compares file size, media metadata,
   and a SHA-256 fingerprint over sampled beginning/end bytes; files must be
   byte-identical to reliably match. Same title or duration is not enough.
5. Wait for both participants to become ready, then test play, pause, seek,
   subtitle selection and recovery after a temporary connection loss.

For production, check browser DevTools Network for successful HTTPS Socket.IO
polling and WebSocket upgrade, server CORS (`WEB_ORIGIN` exactly matches the
page origin), Supabase anonymous auth, and `/health`. Socket.IO can fall back
to HTTP polling if WebSockets are blocked. A TURN server is only needed for
the separate WebRTC file-transfer path; it does not carry this local playback.
P2P transfer should not be claimed as working from this workflow alone.

## Rollback and release order

Build and test in CI first. Deploy the compatible server and Pages artifacts,
then smoke-test health, room creation, join and two-device local playback. A
database migration is a separate operator action with backup and rollback
planning; do not assume reverting application code reverses schema changes.
