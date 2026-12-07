# Afterhours repository guide

This guide describes the repository as it exists today. Architecture documents and ADRs also describe approved future behavior; those plans are labeled as such below. Nothing here implies room, auth, database, or realtime product behavior has been implemented.

## 1. Product and status

Afterhours is intended to let two or three friends watch a video together from separate places, communicate, and leave/rejoin a private room. The current software is the monorepo scaffold and a presentation-only landing page. There is a minimal Express health route, Socket.IO server initialization, and two shared Zod primitives. Authentication, room workflows, participant state, playback, chat, Supabase persistence, and deployment are planned. See `FEATURES.md` for the project’s status list.

## 2. Repository map

```text
apps/
  web/                 React/Vite UI, tests, browser config
  server/              Express app, HTTP/Socket.IO startup, test
packages/
  contracts/           Zod schemas and inferred public types
supabase/
  migrations/          Reserved; no migrations yet
docs/
  decisions/           Six accepted architecture ADRs
  FILE_REFERENCE.md    Short file/path index
  REPOSITORY_GUIDE.md  This guide
.github/workflows/     CI checks
```

Root config: `package.json`, `package-lock.json`, `tsconfig.base.json`, `eslint.config.js`, `.prettierrc.json`, `.gitignore`. Product and developer docs: `GUIDELINES.md`, `ARCHITECTURE.md`, `README.md`, `DEVELOPMENT.md`, `FEATURES.md`, `TESTING.md`.

Detailed file ownership is indexed in `docs/FILE_REFERENCE.md`.

## 3. Architecture and ownership

The approved architecture is a React/TypeScript browser application, a separate Node/TypeScript service, a shared contracts workspace, and future Supabase Auth/PostgreSQL. Socket.IO is the planned sole realtime authority; Supabase Realtime is explicitly excluded for room communication. Cloudflare Pages and a still-undecided WebSocket-capable server host are planned deployment targets.

Approved ownership from `ARCHITECTURE.md`:

- Supabase Auth: user identity.
- PostgreSQL: durable room metadata and recovery snapshots.
- Socket.IO: live connections and participant presence.
- Node.js: host authorization, accepted room commands, canonical in-memory playback state.
- Chat: ephemeral in the initial product.
- Local files: remain on each participant device.

Three states are distinct in the future design: live authoritative process state, durable recovery snapshots, and client-rendered state. Lifecycle policies such as reconnect grace, host transfer, snapshot cadence, and room expiration are still undecided. The ADRs in `docs/decisions/` record why these system boundaries were selected.

## 4. Runtime code walkthrough

### Browser

1. `apps/web/index.html` provides `#root` and loads `/src/main.tsx`.
2. `apps/web/src/main.tsx` imports React, the root API from `react-dom/client`, `App`, and the global CSS; `createRoot(...).render(...)` mounts `<App />` inside `<React.StrictMode>`.
3. `App` in `apps/web/src/App.tsx` wraps a wildcard React Router route around `LandingPage`. The wildcard means all browser paths currently show the same landing page.
4. `LandingPage` composes Navigation, Hero, Preview, Features, HowItWorks, ComingSoon, and Footer. These are ordinary local functions, not exported modules. Only Navigation has state (`open`, via `useState`) for the mobile menu.
5. `styles.css` defines global CSS variables, page/component selectors, responsive media queries, focus-visible treatment, and reduced-motion behavior. Tailwind is loaded by `@import 'tailwindcss'` and the official Vite plugin, though most current styling uses authored CSS classes rather than utility classes.

The preview is static decoration (`role="img"`); its play/pause icons and progress indicator do not operate media. The CTA is an anchor to `#how-it-works`, not a room action.

### Server

1. `apps/server/src/index.ts` reads `PORT` (default 3001) and splits comma-separated `WEB_ORIGIN` (default localhost:5173).
2. It creates an Express app using `createApp()` from `app.ts`, wraps it with Node’s `createServer`, attaches `new Server(server, { cors: { origin: origins } })`, then calls `listen`.
3. `createApp()` currently registers only `GET /health`, which responds with `{ status: 'ok', service: 'afterhours-server' }`.

Express app, HTTP server, and Socket.IO server have different roles: Express defines HTTP middleware/routes; Node’s HTTP server owns the listening socket; Socket.IO attaches a protocol handler to that same server so HTTP health requests and Socket.IO upgrades share the port. No Socket.IO events, auth middleware, or room state is registered yet. CORS origin configuration alone is not authentication or room authorization.

### Shared contracts

`packages/contracts/src/index.ts` defines `roomIdSchema` as a UUID string and `usernameSchema` as a trimmed string with length 1–32, then derives `RoomId` and `Username` using `z.infer`. `package.json` exports `dist/index.js` and `dist/index.d.ts`; TypeScript builds JavaScript and declarations. Consumers declare the workspace dependency. The application source does not yet import these schemas, so sharing is configured but not exercised by app code.

## 5. Technology choices: actual use and tradeoffs

| Technology | Actual role here | Why / tradeoff |
|---|---|---|
| React | Landing page component tree and mobile navigation state. | Components make the presentation composable; adds a client runtime versus static HTML. |
| TypeScript | Web, server, contracts source and builds. | Catches many structural mistakes before runtime; types disappear from JavaScript and cannot validate network input. |
| Vite | Browser dev server and static frontend build. | Fast bundling and official React/Tailwind plugins; browser env values are public and must use `VITE_`. |
| Tailwind CSS | Imported and processed via `@tailwindcss/vite`; design currently mostly uses custom CSS. | Utility framework is available; current stylesheet still carries much of the presentation detail. |
| React Router | Wraps the app and renders a wildcard route. | Establishes routing dependency; no distinct page routes exist yet. |
| Node.js | Runs compiled backend ESM. | Shared JavaScript runtime for server code; runtime/provider operations still need deployment planning. |
| Express | Creates app and health route. | Small HTTP surface; route/auth/domain layers are not built yet. |
| Socket.IO | Instantiated on the HTTP server. | Approved live room transport with reconnect/event features; no events or auth are implemented. |
| Zod | UUID and username runtime schemas. | Runtime validation with inferred TS types; no room event schemas yet. |
| npm workspaces | Root coordinates three packages and symlinks internal dependency. | One lockfile and scripts; build ordering must be explicit for compiled contract imports. |
| Vitest | Test runner in each package. | Familiar Vite-compatible runner; server Supertest currently needs localhost listener access, which may be restricted in some sandbox runs. |
| Supabase | Documentation only. | Approved future auth/database service; no SDK, project URL, credentials, SQL schema, or connection exists. |

Alternatives such as a full-stack frontend framework, Supabase Realtime, custom auth/database, and heavier monorepo orchestrators are described in ADRs and were not selected for the approved scope. Do not infer those systems are configured.

## 6. TypeScript and runtime validation

`tsconfig.base.json` supplies ES2022 target, strict type checking, skipped dependency declaration checks, casing consistency, override checks, and fallthrough checks. Each workspace extends it:

- Web selects DOM libraries, ESNext/bundler resolution, `react-jsx`, `noEmit`, and `@/* -> src/*`.
- Server uses NodeNext module semantics, Node types, `rootDir: src`, and emits to `dist`.
- Contracts uses NodeNext, emits JS plus `.d.ts` declarations to `dist`.

Compile-time types help editors/compiler reason about authored code. They do not check untrusted JSON at runtime. Zod’s `safeParse`/`parse` can validate values at runtime; `z.infer<typeof schema>` derives a static type from that same schema. No app currently calls `safeParse` on an incoming request/event.

The web alias is configured in both TypeScript (`paths`) and Vite (`resolve.alias`); a future `@/thing` import needs both mappings. The current source does not use it.

## 7. npm workspace and command behavior

Root `package.json` lists `apps/web`, `apps/server`, and `packages/contracts` as workspaces. Internal dependency declarations use `"@afterhours/contracts": "*"`, which npm links to the local workspace. The lockfile pins exact resolved versions. A clean environment should run `npm ci`; local development commonly uses `npm install`.

- `npm run dev`: `concurrently` starts root `dev:web` and `dev:server`; `-k` stops siblings when one exits.
- `npm run dev:web`: invokes the web workspace’s Vite dev script.
- `npm run dev:server`: invokes server `dev`, which first builds contracts then starts `tsx watch`.
- `npm run build`: sequentially builds contracts, web, then server.
- `npm run typecheck`: sequentially checks contracts, web, server.
- `npm run lint`: ESLint flat config scans repository JS/TS files, ignoring `dist` and `node_modules`.
- `npm run test`: invokes `test` for each workspace that defines one.
- `npm run format`: runs Prettier write over the repository. Review its diff carefully because this command can reformat many files.

Separate builds mean each deployable app has its own output (`apps/web/dist`, `apps/server/dist`), while contracts exports compiled `packages/contracts/dist`. `npm run build` guarantees ordering. Directly running the server production entry assumes contracts have already been built and are present.

## 8. Configuration and environment

- `.env.example` in the web workspace sets `VITE_API_BASE_URL`; Vite embeds `VITE_` values into browser code, so they are public.
- Server `.env.example` documents `PORT` and `WEB_ORIGIN`. `index.ts` reads `process.env`, but no dotenv loader is installed; local shell/export or runtime environment must provide values. Defaults make the current server start without them.
- `WEB_ORIGIN` controls Socket.IO CORS allowed origin only.
- `.gitignore` excludes `.env*` other than `.env.example`, dependencies, dist, logs, coverage, and TypeScript build info.
- CI checks out source, uses Node 22, runs `npm ci`, lint, typecheck, test, build.
- `.prettierrc.json` selects single quotes, no semicolons, trailing commas.

There is no separate Tailwind config file: Tailwind v4 is imported in CSS and its official Vite plugin is configured in Vite. No shadcn/ui components are present.

## 9. Tests and quality checks

- `apps/web/src/App.test.tsx`: renders the app, checks hero/upcoming headings, and confirms the CTA href. It does not click mobile navigation or run a real browser viewport.
- `apps/server/test/app.test.ts`: uses Supertest to request `/health` and compare status/body. This opens a loopback listener internally; some restricted environments reject it with `EPERM`.
- `packages/contracts/src/index.test.ts`: verifies UUID acceptance/rejection and username trimming/length rules.
- `apps/web/src/test/setup.ts`: loads `@testing-library/jest-dom/vitest`.

Vitest/jsdom tests are unit/component-level. There are no browser end-to-end tests, multi-client tests, Socket.IO event tests, Supabase integration tests, auth tests, or migration tests. The intended Playwright scenarios are future architecture guidance, not existing coverage.

## 10. Development, build, deployment

For local setup: `npm ci`, optionally copy environment examples to ignored `.env` files, then `npm run dev`. Web uses Vite default port 5173; server defaults to 3001. `VITE_API_BASE_URL` is declared but current frontend code does not read it or make HTTP/socket connections.

Production build compiles contracts declarations/JS, typechecks and bundles the web app, and compiles server TS to Node ESM. The architecture plans Cloudflare Pages for the static site and an undecided WebSocket-capable host for the server, with Supabase managed Auth/PostgreSQL. No deployment files, CI deploy job, Supabase integration, or production secrets exist.

## 11. Debugging this repository

### Vite/build errors
Run `npm run build --workspace @afterhours/web`. Check the exact workspace’s Vite config, plugin versions, CSS import, then its TS config. For alias resolution, verify both `apps/web/tsconfig.json` and `apps/web/vite.config.ts`.

### TypeScript errors
Run `npm run typecheck` and read the first failing workspace. Check inherited settings from root `tsconfig.base.json`, module resolution, file inclusion, and whether an import crosses workspace package exports correctly. Check `packages/contracts/dist` exists when consuming package output is required.

### Missing workspace module
Confirm workspace name and dependency declaration match exactly. Run `npm ls @afterhours/contracts`, then `npm run build --workspace @afterhours/contracts`; check `main`, `types`, `exports`, and `files` in its manifest. The package source is not exported directly.

### Backend startup/HTTP
Check `PORT` availability and env values. `app.ts` owns route registration; `index.ts` owns listening and Socket.IO attachment. Request `http://localhost:3001/health`. If this returns connection refused, inspect startup log and listen port. If CORS appears, inspect `WEB_ORIGIN`; CORS is not auth.

### Socket.IO
Today there are no event handlers. First verify the HTTP server starts and Socket.IO constructs; future event work should add handlers and validation in a distinct server module and test both accepted and rejected payloads. Do not confuse a successful websocket handshake with authorized room membership.

### Browser/UI
Inspect browser console and Network panel, confirm Vite serves `apps/web/index.html`, and check React root `#root` against `main.tsx`. CSS is global in `src/styles.css`. Browser env values are build-time and only `VITE_` prefixed values are exposed.

### Tests and lint
Run the specific workspace test command, then the root suite. A Supertest `EPERM` indicates sandbox loopback restrictions, not necessarily a route assertion failure. Lint errors identify file/line; remove truly unused imports or correct syntax rather than suppressing rules. Check `git diff --check` and `git status` before commit.

## 12. Engineering review: current limitations

Severity describes repository concerns, not proven production incidents.

### High
- **No product backend behavior exists.** Socket.IO is initialized without auth/event handlers; no rooms or persistence. Do not represent it as a usable watch-party app.
- **Server test needs loopback.** It fails in this restricted execution context with `EPERM`, which can make local/CI verification environment-dependent. Prefer a testable handler abstraction or run in a permitted CI environment; ensure CI actually executes it.

### Medium
- **Frontend navigation state is only partly exercised.** Mobile menu implementation has no test for open/close or anchor selection; test with user events and an actual browser viewport when practical.
- **Page source and CSS are compressed into long lines.** This impairs review and maintenance; format/refactor in an explicitly authorized cleanup, preserving visual behavior.
- **Typography comes from Google Fonts via CSS `@import`.** This adds an external runtime font request and can fall back offline; decide whether external font dependency is acceptable or bundle/self-host later.
- **No dotenv loading.** `.env.example` exists, while server code reads `process.env` directly. Shell exports work; copying `.env.example` alone does not load it. Documented local env workflow should be aligned with actual loading behavior.
- **CORS only filters browser origins.** It does not authenticate Socket.IO clients or authorize rooms. JWT validation and server-derived identity remain future security work.
- **`react-router-dom` is used for a single wildcard route.** It is currently scaffold value; multiple routes would justify it more fully.

### Low
- **No shadcn/ui components are installed/configured.** The approved ADR calls for selective use; current landing page uses authored CSS, which is reasonable at this stage.
- **`VITE_API_BASE_URL` is declared but unused.** This is a future integration placeholder, not working frontend connectivity.
- **The root `format` command rewrites all files.** It should be used with awareness and followed by a diff review.
- **No dedicated frontend interaction/E2E coverage.** Current test checks static headings and CTA target only.

### Optional improvement
- Add reduced-motion and responsive browser assertions to tests, and make the decorative preview regression-checkable without treating it as functionality.
- Keep architecture docs clear about current implementation versus target plan; `ARCHITECTURE.md` already states much of the distinction.

No issues were changed as part of this guide.

## 13. Extension procedures

### Add a frontend page
Create a component under `apps/web/src` or a future route-owned folder, add a `Route` in `App.tsx`, and test route rendering. For navigation, use Router links for paths and native anchors for same-page section IDs. Consider hosting fallback behavior before using client routes in production.

### Add a reusable component
Create it only when there is repeated UI or a meaningful semantic boundary. Keep props explicit, use a type for props, include keyboard/focus behavior, and style using existing CSS tokens. Add a focused component test if behavior matters.

### Add a shared Zod schema
Define in `packages/contracts/src`, export schema and inferred type from `index.ts` or a deliberately public subpath, add schema tests, build contracts, then import from `@afterhours/contracts`. Validate at the untrusted boundary using `safeParse`; do not rely on TypeScript types for JSON.

### Add an HTTP endpoint
Add route to `createApp()` in `apps/server/src/app.ts` or a router module mounted there. Keep listening concerns in `index.ts`. Validate request input and return structured responses; test route behavior through Supertest where listener access is available.

### Add middleware
Register with Express in `createApp()` before routes that need it. Middleware order matters. Scope it intentionally; add tests for both allowed and rejected requests.

### Add a Socket.IO event (future)
First add payload schema/type to contracts, test validation, then register a named handler in a server event module. Derive identity from authenticated server socket context, validate room scope/permissions, acknowledge acceptance/rejection, and broadcast only server-accepted state. None of those mechanisms exist yet.

### Add environment variable
Add safe blank/default example to correct app `.env.example`; read it in the owning process, validate required values on startup, document whether loading is provided by shell/hosting/runtime, and add no secrets to Git. Prefix browser variables `VITE_` only if they are explicitly public.

### Add dependency
Identify owning workspace, use npm workspace flag where appropriate (`npm install package --workspace @afterhours/web`), review peer requirements and license/size, commit updated manifest and root lockfile together, then run build/typecheck/lint/tests.

### Add test
Place it with its package (`*.test.ts[x]`), describe behavior, use assertions that would fail for meaningful regressions, and keep integration boundaries real where practical. Run targeted workspace test, then root `npm test`.

### Add migration
Future SQL belongs under `supabase/migrations` with ordered version names. Review RLS, constraints, rollback/recovery, and test against a non-production Supabase project. Directory is currently empty; no migration CLI is configured.

### Add media provider (future)
Follow architecture guidance: keep provider implementation separate under a media feature, define only a genuinely shared player contract, keep playback coordination provider-neutral, and do not move file bytes to the server. Add provider-specific validation and tests. No player/provider module exists yet.

## 14. Useful commands

```sh
npm ci
npm run dev
npm run dev:web
npm run dev:server
npm run build
npm run typecheck
npm run lint
npm run test
npm run test --workspace @afterhours/web
npm run format
git status --short
git diff --check
```
