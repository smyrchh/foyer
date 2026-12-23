# Production deployment

[Topology and release checks](deployment/overview.md) · [Trust boundaries](architecture/security.md)

Use `npm run verify` with the default local fixture before release. The placeholder build is only for validation. Run the configured provider builds with real public environment values for publication.

This repository uses Cloudflare Pages for the React/Vite frontend, a Render
Node.js Web Service for Express and Socket.IO, Supabase for anonymous identity
and PostgreSQL, and GitHub for source control and CI. This guide prepares the
deployment; it does not deploy or migrate anything.

## Architecture and state

```text
Browser -- HTTPS/static assets --> Cloudflare Pages
Browser -- HTTPS + Socket.IO (WSS) --> Render Web Service
Render -- Supabase Auth/PostgreSQL RPC --> Supabase
GitHub main --> production builds; other branches --> previews/CI
```

The browser has only the Supabase project URL and publishable key. Socket.IO
validates Supabase access tokens on the server. `SUPABASE_SECRET_KEY` stays in
Render and is never prefixed with `VITE_`. PostgreSQL stores profiles, visits, leases, room settings, media history, persistent queues and versioned playback snapshots. The Node process still validates and orders live playback commands; accepted video commands are checkpointed through server-only compare-and-swap RPCs, with a 30-second checkpoint while playing. A process restart recovers media identity, subtitle selection metadata, playback revision, and projected position. Presence, readiness, local files, subtitle bytes/cues, and object URLs remain transient. After a refresh, reselect external media or use a matching retained device copy. No media upload, Redis adapter, or distributed live event system is used.

## Applying playback recovery migrations

Check that the target project has the [complete migration history](../supabase/migrations) before deploying the matching backend. The snapshot table uses RLS and server-only RPCs. The Render service role is the intended caller. Apply [durable rooms](../supabase/migrations/20261221084204_durable_rooms.sql) after the previous five migrations before updating the server and then the frontend. No new credentials are needed. Drain old servers before enabling persistent rooms. Older versions cannot enforce permission presets. Avoid deleting anonymous users who own rooms. Deleting an owner cascades to the room. Handle any missing schema changes separately after reviewing the target and SQL.

## Runtime and workspace commands

The repository pins Node.js `22.23.4` in `.node-version`, declares a compatible
Node/npm range in the root `package.json`, and uses one root
`package-lock.json`. Use Node 22.23.4 and npm 10 or 11 for local development,
CI, Pages builds, and Render.

| Purpose                   | Command                                 |
| ------------------------- | --------------------------------------- |
| Install all workspaces    | `npm ci`                                |
| Frontend production build | `npm run build:web`                     |
| Backend production build  | `npm run build:server`                  |
| All production builds     | `npm run build`                         |
| Type checks               | `npm run typecheck`                     |
| Lint                      | `npm run lint`                          |
| Tests                     | `npm run test`                          |
| Render start command      | `npm run start --workspace apps/server` |

Each app build builds `@foyer/contracts` first. The backend's production
start runs compiled JavaScript from `apps/server/dist`; it does not require
`tsx`, an `.env` file, or any other development-only runtime tool. Development
commands can still read workspace `.env` files.

Foyer keeps the existing GitHub and Pages addresses. The current Render service
The server package is `@foyer/server`. Use the workspace path
`apps/server` for new deployments. Keep the Pages origin stable so existing
anonymous sessions, saved preferences and local downloads remain available.
The original local Supabase project ID, browser storage keys and v1 data channel
label remain compatible with earlier installations.

## Cloudflare Pages

Create a Git-connected **Pages** project (not a Worker) with these settings:

| Setting                   | Value                       |
| ------------------------- | --------------------------- |
| Repository root directory | `.` (repository root)       |
| Production branch         | `main`                      |
| Build command             | `npm run build:web`         |
| Build output directory    | `apps/web/dist`             |
| Root dependency lockfile  | `package-lock.json`         |
| Node build version        | `22.23.4` (`.node-version`) |

Pages installs the root npm workspace before running the build. The Vite
configuration explicitly writes to `apps/web/dist`. `apps/web/public/_redirects`
routes deep links such as `/room/<uuid>` to the SPA entry point. Configure other
branches as preview deployments in Pages' Git integration; do not designate
feature branches as production.

Add these build variables in **both Production and Preview** environments:

| Variable                        | Value                                                           |
| ------------------------------- | --------------------------------------------------------------- |
| `VITE_SUPABASE_URL`             | Supabase project URL (`https://…supabase.co`)                   |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Supabase publishable/anon browser key                           |
| `VITE_SOCKET_URL`               | Render service HTTPS URL, e.g. `https://<service>.onrender.com` |

The `VITE_` variables are included in the public JavaScript bundle. Only put the
Supabase publishable key there. Never set service-role, secret, database
password, or other server credentials in Cloudflare Pages. Production builds
fail if the required values are missing, if the Supabase/socket URL is not
HTTPS, or if a secret-like `VITE_` variable name is detected. Preview builds
must target a backend whose `WEB_ORIGIN` explicitly allows that preview origin.

## Render Web Service

The root `render.yaml` defines one free Node web service on `main`. Create it as
a Blueprint from the repository and review the displayed service/environment
settings before confirming. Its configuration is:

| Setting        | Value                                          |
| -------------- | ---------------------------------------------- |
| Root directory | `.`                                            |
| Runtime        | Node.js (`22.23.4` via `.node-version`)        |
| Plan           | Free, as requested                             |
| Build command  | `npm ci --include=dev && npm run build:server` |
| Start command  | `npm run start --workspace apps/server`        |
| Health check   | `/health`                                      |
| Branch         | `main`                                         |

Render sets `PORT`; the server validates it and binds to `0.0.0.0`. Render
terminates TLS and accepts secure WebSocket traffic at the service's HTTPS
origin. Node handles graceful `SIGTERM`/`SIGINT` shutdown and closes Socket.IO
and HTTP connections, with a bounded timeout.

Set these variables in the Render service dashboard when creating the Blueprint
(the YAML intentionally uses `sync: false` for values that are not source):

| Variable              | Value                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`            | `production` (set by `render.yaml`)                                                                           |
| `SUPABASE_URL`        | Supabase project URL                                                                                          |
| `SUPABASE_SECRET_KEY` | Supabase server-side secret/service-role key                                                                  |
| `WEB_ORIGIN`          | Exact production Pages origin, e.g. `https://<project>.pages.dev`; comma-separate additional approved origins |

`WEB_ORIGIN` accepts HTTPS origins only in production, with no path. Add a
preview origin only when that preview needs to use this server. Socket.IO CORS
uses this exact allowlist; authentication independently verifies each access
token. The HTTP health response exposes only a generic status and service name.

**Free-tier limitation:** Render documents free instances as unsuitable for
production use and they may spin down when idle. This also means downtime and
in-memory room playback resets. Keep the requested free plan for a trial only;
before a real production launch, select an always-on plan and verify capacity
and recovery expectations.

## Supabase setup and migrations

1. Configure the production Supabase project and enable Anonymous Sign-ins.
2. Set the project URL and publishable key in Cloudflare; set the project URL
   and server-only secret key in Render.
3. Ensure the production database has the versioned SQL under
   `supabase/migrations/` and that Row Level Security and RPC permissions match
   the migration.
4. Before applying a migration, authenticate/link the Supabase CLI to the
   intended production project and inspect remote history:

   ```sh
   npx supabase login
   npx supabase link --project-ref <production-project-ref>
   npx supabase migration list --remote
   ```

5. Compare the remote list with every file in `supabase/migrations/`. Only
   after review, apply pending versioned migrations with:

   ```sh
   npx supabase db push --remote
   ```

`db push` applies migrations absent from Supabase's migration history; it does
not blindly replay files already recorded as applied. The room-management SQL
was previously applied manually through the dashboard, so verify the remote
migration history before pushing. If the schema exists but its version is
missing from history, do not rerun the SQL or blindly use `migration repair`:
inspect the remote schema and history, then reconcile the history with a reviewed
recovery plan. Going forward, make schema changes only in new timestamped
migration files and apply each once through the CLI. Supabase documentation
explains remote migration history and pending-migration behavior in its
[database migration guide](https://supabase.com/docs/guides/deployment/database-migrations).

## GitHub and deployment workflow

- Keep `main` as the production branch.
- Open feature branches and pull requests for changes. GitHub Actions runs
  install, lint, type checking, tests, and builds on pushes and pull requests.
- Connect Cloudflare Pages to the same repository: `main` is production and
  non-production branches are previews.
- Connect Render via the root Blueprint. The Blueprint targets `main` and
  deploys only the backend service.
- Review CI and provider build logs before promoting or merging. Database
  migrations require a separate reviewed operation; they are not run by Render
  startup or the frontend build.
- This repository has no automatic production migration step and no client
  upload/storage path.

## Rollback

For an application regression, use the provider dashboard to redeploy the last
known-good Cloudflare Pages deployment and Render deploy. Keep frontend and
backend event contracts compatible during a rollback. A database migration is
not automatically rolled back with application code: inspect the change and
prepare a new forward migration if schema correction is needed. Avoid destructive
manual SQL and do not assume restoring the previous server binary reverses a
migration.

## Troubleshooting

- **Pages build cannot import contracts:** confirm the repository root is `.`;
  run `npm ci` and `npm run build:web` from the root. The web build compiles the
  contracts workspace first.
- **Pages says an env var is missing:** set the three `VITE_` variables for the
  correct Production or Preview environment, then trigger a new build.
- **Room socket fails while page loads:** confirm `VITE_SOCKET_URL` is the
  Render HTTPS URL and that the request uses WSS; check the browser Network
  panel and Render logs.
- **CORS rejection:** add the exact browser origin to `WEB_ORIGIN` in Render.
  Include scheme and hostname, omit path/trailing route, and redeploy the
  backend.
- **Render exits during startup:** check required `SUPABASE_URL`,
  `SUPABASE_SECRET_KEY`, valid `PORT`, and HTTPS-only `WEB_ORIGIN` in production.
  Values are intentionally not printed in startup errors.
- **Health check fails:** request `https://<service>.onrender.com/health` and
  confirm it returns HTTP 200; inspect the Render service log for startup errors.
- **Migration history differs:** run `npx supabase migration list --remote`,
  compare the SQL schema and history, and reconcile intentionally before any
  `db push`.
- **Active viewing state does not recover:** confirm the two playback recovery
  migrations are present in remote history and that Render has the correct
  `SUPABASE_URL` and `SUPABASE_SECRET_KEY`. Readiness and local File selections
  are temporary and must be reported again by each browser.

## Peer transfers

No extra persistent service, bucket, table, migration or long-running transfer worker is required. Roll out the matching Render service before Pages. The new client needs the versioned signaling handlers to share. Keep a single Socket.IO process and HTTPS/WSS. If setting a CSP, allow the built ES module workers from the site origin and the existing local media Blob URLs. A backend rollback interrupts signaling. Existing connections lose authorization after the bounded lease. Local checkpoints remain subject to retention and browser eviction.

### Server configuration

Configure these optional variables only on Render or the local **server** process. Comma-separated lists allow up to six URLs of each kind. Unconfigured ICE uses browser host candidates. This can fail even between isolated profiles on the same machine.

| Variable           | Meaning                                                                                                        |
| ------------------ | -------------------------------------------------------------------------------------------------------------- |
| STUN_URLS          | Operator-approved STUN URLs such as stun:stun.example.org:3478. The provider can observe connection metadata   |
| TURN_KEY_ID        | Cloudflare Realtime TURN key ID (`uid`)                                                                        |
| TURN_KEY_API_TOKEN | Secret issued with that TURN key. Keep this on the server                                                      |
| TURN_URLS          | Optional TURN URLs such as turn:relay.example.org:3478?transport=udp,turns:relay.example.org:443?transport=tcp |
| TURN_SECRET        | High-entropy shared secret of at least 24 characters, matching the relay's REST shared-secret configuration    |
| TURN_RELAY_ONLY    | true forces relay candidates and requires configured TURN. Defaults to false                                   |

Choose one TURN provider. Mixing configurations prevents startup.

- **Cloudflare Realtime** — Set both key variables and leave `TURN_URLS` and `TURN_SECRET` empty. Node requests [temporary ICE credentials](https://developers.cloudflare.com/realtime/turn/generate-credentials/) for one hour. If `STUN_URLS` is empty, discovery uses `stun:stun.cloudflare.com:3478`. A failed provider request or four-second timeout leaves direct connections available unless relay-only mode is enabled.
- **[coturn](https://github.com/coturn/coturn/wiki/turnserver)** — Set `TURN_URLS` and `TURN_SECRET` and leave both Cloudflare variables empty. Enable shared-secret authentication, set a realm and match the private secret on the server and relay. Use synchronized clocks and valid TLS certificates for turns. Node signs credentials valid for ten minutes.

The authenticated, rate-limited `transfer:ice` Socket.IO request requires two online room members with active transfer sessions. A new connection requests fresh configuration. Provider refresh policies can cause long relayed sessions to reconnect. Never put a permanent token or shared secret in Pages, Vite, client logs or the repository.

Keep TURN optional. A relay forwards encrypted media bytes and can incur substantial traffic costs. Apply per-user and total allocation quotas, bandwidth caps and network destination restrictions at the relay. Deny private, loopback, link-local and multicast destinations on public deployments. Limit public ingress to configured listen and allocation ports. Monitor allocation failures, total traffic and costs without recording SDP, ICE addresses, room IDs, filenames or credentials. Endpoint rate limits cannot enforce a bandwidth budget. A sender serving two recipients uploads approximately two originals. TURN additionally handles ingress and egress for relayed traffic.

### Public build limits

| Variable                  | Default | Accepted range                       |
| ------------------------- | ------- | ------------------------------------ |
| VITE_TRANSFER_MAX_MIB     | 32768   | 1–65536                              |
| VITE_TRANSFER_CONCURRENCY | 4       | 1–6 live tasks                       |
| VITE_TRANSFER_BLOCK_KIB   | 1024    | 512, 1024 or 2048                    |
| VITE_TRANSFER_FRAME_KIB   | 32      | 4–32, reduced for SCTP overhead      |
| VITE_TRANSFER_BUFFER_KIB  | 256     | 128–4096 high watermark. Low is half |
| VITE_TRANSFER_WINDOW      | 3       | 1–4 outstanding blocks per receive   |

Invalid values fall back to defaults. Both peers apply their local limits. Allow additional disk for export, local Matroska preparation and other site usage. Estimates can overstate free space. Reduce concurrency or the window on memory-constrained devices. See [performance checks](../TESTING.md).

If a recipient is missing, check each profile's room membership, transfer compatibility and browser storage permissions. Repeated connecting with working signaling suggests an ICE route problem. Try approved STUN, then test TURN over UDP and TCP/TLS. Server sleep beyond the grace period requires both members to rejoin. A closed or expired room requires a fresh authorized transfer. Clearing site data can permanently remove partial files, completed copies and the anonymous identity.
