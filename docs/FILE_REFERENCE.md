# Afterhours file reference

## Repository root

| File | Responsibility |
|---|---|
| `package.json` | npm workspace membership and root dev/build/check/test/format scripts. |
| `package-lock.json` | Exact dependency resolution for reproducible installs across workspaces. |
| `tsconfig.base.json` | Shared strict TypeScript compiler defaults. |
| `eslint.config.js` | Flat ESLint configuration for JavaScript/TypeScript and browser/Node globals. |
| `.prettierrc.json` | Formatting style. |
| `.gitignore` | Excludes dependencies, build output, env files, coverage, and generated metadata. |
| `GUIDELINES.md` | Permanent engineering and product constraints. |
| `ARCHITECTURE.md` | Approved target system, ownership, proposed events, and unresolved policies. |
| `README.md` | Project overview and quick start. |
| `DEVELOPMENT.md` | Local development and environment setup. |
| `FEATURES.md` | Completed versus planned scope. |
| `TESTING.md` | Test scope and commands. |
| `.github/workflows/ci.yml` | GitHub Actions install, lint, typecheck, test, and build job. |

## Applications and packages

| Path | Responsibility / relationships |
|---|---|
| `apps/web/package.json` | Frontend workspace scripts and React/Vite/Router/Tailwind/test dependencies. |
| `apps/web/index.html` | Vite HTML entry document and `#root` mount target. |
| `apps/web/src/main.tsx` | Imports app/CSS, finds root element, mounts React StrictMode. |
| `apps/web/src/App.tsx` | Router shell and composed landing-page sections/components. |
| `apps/web/src/styles.css` | Global design tokens, component styles, breakpoints, reduced motion. |
| `apps/web/src/App.test.tsx` | Landing page smoke/anchor test using Testing Library and Vitest. |
| `apps/web/src/test/setup.ts` | Loads jest-dom matchers into Vitest. |
| `apps/web/vite.config.ts` | React and Tailwind Vite plugins, `@` source alias. |
| `apps/web/vitest.config.ts` | jsdom test environment and setup file. |
| `apps/web/tsconfig.json` | Browser/bundler TypeScript settings and alias types. |
| `apps/web/.env.example` | Browser API base URL placeholder. |
| `apps/server/package.json` | Backend workspace scripts and Express/Socket.IO/tool dependencies. |
| `apps/server/src/app.ts` | Express application factory and `/health` route. |
| `apps/server/src/index.ts` | Reads env, creates HTTP server, attaches Socket.IO, listens. |
| `apps/server/test/app.test.ts` | Health route test with Supertest. |
| `apps/server/tsconfig.json` | Node ESM-compatible TypeScript output in `dist`. |
| `apps/server/.env.example` | Port and allowed web-origin values. |
| `packages/contracts/package.json` | Package identity, build entry/exports and scripts. |
| `packages/contracts/src/index.ts` | Zod room-ID and username schemas plus inferred types. |
| `packages/contracts/src/index.test.ts` | Contract validation tests. |
| `packages/contracts/tsconfig.json` | Emits JS and `.d.ts` declarations from contract source. |
| `supabase/migrations/` | Reserved for future versioned SQL migrations; currently empty. |
| `docs/decisions/` | Six approved ADRs (frontend, backend, state, persistence, monorepo, deployment). |
| `docs/REPOSITORY_GUIDE.md` | Detailed onboarding and maintenance guide. |
| `docs/FILE_REFERENCE.md` | This concise path index. |

## Current dependency direction

`apps/web` and `apps/server` both declare `@afterhours/contracts`. At present, no source file imports it yet. Build order is contracts → web → server; server development rebuilds contracts before launching `tsx watch`.
