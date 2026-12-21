# Development

[Fresh checkout setup](docs/development/setup.md) · [Verification matrix](docs/development/testing.md)

For a disposable room without credentials use `npm ci` and `npm run dev:fixture`. Open http://127.0.0.1:4173 in two separate profiles. For full development with Supabase follow the steps below.

Use Node.js `22.23.4` from `.node-version` with npm 10 or 11. Install the root
workspace once with `npm ci`; keep the root `package-lock.json` authoritative.
Copy `apps/web/.env.example` to `apps/web/.env.local` and
`apps/server/.env.example` to `apps/server/.env`. Frontend `VITE_` values are
public. Never place server secrets in web environment files or source control.

From the repository root, use `npm run dev` to start both applications,
`npm run dev:web` or `npm run dev:server` to run either independently, and
`npm run build`, `npm run build:web`, or `npm run build:server` for production
builds. Also available: `npm run typecheck`, `npm run lint`, `npm run test`, and
`npm run format`. Workspace builds compile `@afterhours/contracts` before
consumers. The combined dev command compiles it once before starting both apps.

The frontend runs on Vite port 5173 and connects to Socket.IO using
`VITE_SOCKET_URL` (local default `http://localhost:3001`). Supabase browser
configuration uses `VITE_SUPABASE_URL` and
`VITE_SUPABASE_PUBLISHABLE_KEY`. The backend listens on `PORT` (local default
3001), allows the comma-separated `WEB_ORIGIN`, and requires `SUPABASE_URL` and
`SUPABASE_SECRET_KEY`. A legacy Supabase service-role key environment name is
accepted by the server for existing local setups.

Before using room actions, apply all [ordered migrations](supabase/migrations) through
`20261221084204_durable_rooms.sql` to the isolated development database and
enable Anonymous Sign-ins. The server-side secret must remain private. Room
tables use RLS and privileged room RPC operations run only through the trusted
server role. Production deployment setup and migration review are documented
in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Local peer transfers

Use the repository Node version, run `npm ci` and start both apps as above with all current migrations applied. Persistent rooms store offer metadata. Byte ranges and files stay on the device. Open two independent authenticated profiles on localhost. A normal tab and another tab in the same profile usually share an identity. Use HTTPS on different devices. Select the transfer arrows beside Invite, choose a recipient, send a file and accept it in the second profile.

The default app has no external ICE service. Configure STUN for tests across networks and optional TURN for restrictive NATs as described in [deployment](docs/DEPLOYMENT.md). Restart Node after changing those server settings. Web limits are build inputs. Keep TURN secrets out of web environment files. Use [the local test suite](TESTING.md) for a disposable loopback STUN setup.

The web workspace declares the already locked @noble/hashes and Zod packages directly. Run `npm run build --workspace @afterhours/contracts` after changing shared signaling types. See [transfer internals](docs/TRANSFERS.md) before changing the protocol, storage version or verification ordering.
