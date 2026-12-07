# Development

Node.js 20+ and npm are required. Copy `apps/web/.env.example` to `apps/web/.env` and `apps/server/.env.example` to `apps/server/.env`. Frontend values use Vite's `VITE_` prefix and are public. The server accepts `PORT`, comma-separated `WEB_ORIGIN`, `SUPABASE_URL`, and `SUPABASE_SECRET_KEY` (the legacy service-role key name is also accepted). Never put server secrets in web env or source control.

From the repository root: `npm install`, `npm run dev` (both apps), `npm run dev:web`, `npm run dev:server`, `npm run build`, `npm run typecheck`, `npm run lint`, `npm run test`, `npm run format`.

The frontend is available on Vite's port 5173 and connects to Socket.IO at `VITE_API_BASE_URL` (default `http://localhost:3001`). The backend listens on port 3001 by default and allows the configured web origin. Apply `supabase/migrations/202612070001_room_management.sql` to a Supabase project before using room actions. Enable Anonymous Sign-ins in Supabase Auth. Configure matching URL/anon key in web env and URL/secret key in server env. The server secret must remain server-side; tables are RLS enabled and RPCs are executable only by `service_role`.

The migration can be applied with Supabase CLI after linking the project: `npx supabase link --project-ref <project-ref>` then `npx supabase db push`. This project does not currently pin or configure the Supabase CLI.
