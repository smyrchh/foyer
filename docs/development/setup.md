# Start a room locally

Use Node **22.23.4** from [.node-version](../../.node-version), npm 10 or 11 and a POSIX shell. The workspace accepts Node 22.23.4 up to but excluding 23. On Windows use WSL for shell commands. Install once at the repository root.

```sh
git clone https://github.com/smyrchh/afterhours.git
cd afterhours
npm ci
npm run dev:fixture
```

Visit http://127.0.0.1:4173 in a regular window and another profile or private window. Two tabs in the same profile normally share an identity. No environment files or hosted project are needed. Clear inherited `E2E_` overrides before starting. This command uses the same in-memory Auth/RPC fixture, production Socket.IO handlers and loopback STUN responder as Playwright. It binds the web app, API, restart controller, UDP responder and fixture to loopback ports 4173, 4311, 4312, 4313 and 54329 respectively. The fixture is disposable. Never expose it through a tunnel. Stop with Ctrl+C before running browser tests. Restart after edits because fixture mode disables hot updates.

## Try both paths

1. Create a room as Rin, click Invite and open the link as Kai. Enter a name and press Enter.
2. Choose `apps/web/public/tokyo.mp4` as the host. For local matching, select that same file as Kai. Pause, seek and check Sync insights in both windows.
3. For sharing, start a fresh room and select the film only as Rin. Use Share video, check the recipient and send. Accept as Kai, then choose Prepare video. Both tabs must stay open. For a longer interruption test use the [benchmark](testing.md).
4. Select `apps/web/public/tokyo.vtt` in Subtitles & appearance on both devices. Try V for focus, C for captions or M for local mute. Music has a separate shared queue.

## Use real local Auth and PostgreSQL

Docker is optional for the fast path. Read the [port exposure warning](../../supabase/README.md) first. Use only an isolated or properly firewalled machine. These commands target the local stack.

```sh
docker network inspect afterhours-local >/dev/null 2>&1 || docker network create -o com.docker.network.bridge.host_binding_ipv4=127.0.0.1 afterhours-local
npm run db:local:start
npm run test:e2e:local
```

The CLI uses [config.jsonc](../../supabase/config.jsonc) with anonymous sign-ins enabled. A fresh database applies [the ordered migrations](../../supabase/migrations). For an existing local volume check `npx supabase migration list` and apply only missing migrations with `npx supabase migration up`. The pinned CLI targets local by default. Omit all remote flags. Never reset a shared database. The test runner obtains local credentials from CLI status.

For hot reload against that stack, copy the two examples only if the destination files do not exist.

```sh
cp -n apps/web/.env.example apps/web/.env.local
cp -n apps/server/.env.example apps/server/.env
```

Use the local status values privately. `VITE_SUPABASE_URL` and `SUPABASE_URL` both point to http://127.0.0.1:54321. Set `VITE_SUPABASE_PUBLISHABLE_KEY` to the local public key, `VITE_SOCKET_URL=http://localhost:3001`, `WEB_ORIGIN=http://localhost:5173` and `PORT=3001`. Only `apps/server/.env` receives `SUPABASE_SECRET_KEY`. Leave TURN settings empty for local testing. Every `VITE_` value is public.

```sh
npm run dev
# After stopping the app
npm run db:local:stop
```

Open http://localhost:5173. Rebuild shared contracts after changes with `npm run build --workspace @afterhours/contracts`. Use `npm run build:check` to validate with dummy HTTPS values. Use `npm run build` with real public HTTPS build inputs for deployment. See [testing](testing.md) and [deployment](../deployment/overview.md).
