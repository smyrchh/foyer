# Development

Node.js 20+ and npm are required. Copy `apps/web/.env.example` to `apps/web/.env` and `apps/server/.env.example` to `apps/server/.env`. Frontend values use Vite's `VITE_` prefix and are public. The server accepts `PORT`, comma-separated `WEB_ORIGIN`, `SUPABASE_URL`, and `SUPABASE_SECRET_KEY` (the legacy service-role key name is also accepted). Never put server secrets in web env or source control.

From the repository root: `npm install`, `npm run dev` (both apps), `npm run dev:web`, `npm run dev:server`, `npm run build`, `npm run typecheck`, `npm run lint`, `npm run test`, `npm run format`.

The frontend is available on Vite's port 5173 and connects to Socket.IO at `VITE_API_BASE_URL` (default `http://localhost:3001`). The backend listens on port 3001 by default and allows the configured web origin. Apply `supabase/migrations/202612070001_room_management.sql` to a Supabase project before using room actions. Enable Anonymous Sign-ins in Supabase Auth. Configure matching URL/anon key in web env and URL/secret key in server env. The server secret must remain server-side; tables are RLS enabled and room RPCs are restricted to the trusted server role.

In a room, the host chooses a local MP4 or WebM file. Each viewer chooses their own copy. After browser codec support, metadata, duration and a sampled SHA-256 fingerprint match, the participant is marked ready. The server receives only this metadata; file bytes and local paths never leave the browser. The sampled fingerprint covers up to 64 KiB from the start and end plus file size. It is a practical match check, not proof of complete byte-for-byte identity.

The Node process owns the live media ID, participant readiness and playback position/status/revision/timestamp in memory. `playback:sync` runs every five seconds and when a tab becomes visible. Clients estimate server clock offset, let small drift pass, adjust playback rate for moderate drift, and seek for larger drift. A server restart clears this live state; PostgreSQL persists room metadata only. After a full page refresh a participant must choose the local file again because browsers do not preserve a `File` object.

The migration can be applied with Supabase CLI after linking the project: `npx supabase link --project-ref <project-ref>` then `npx supabase db push`. This project does not currently pin or configure the Supabase CLI.
