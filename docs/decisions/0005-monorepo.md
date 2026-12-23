# ADR 0005 — Monorepo and shared contracts

- **Status:** Accepted

## Context

The browser and server must exchange a stable event protocol with runtime validation. Keeping independently maintained payload definitions risks client/server drift.

## Options considered

- Separate repositories and duplicated contracts.
- One repository with npm workspaces and a shared package.
- One repository with informal type imports from an application directory.

## Decision

Use npm workspaces for `apps/web`, `apps/server`, and `packages/contracts`. The contracts package owns shared Zod schemas and TypeScript event types. Database migrations live under `supabase/migrations`; ADRs live under `docs/decisions`.

## Positive consequences

- Client and server can import one versioned-in-repository wire contract.
- One npm lockfile and consistent workspace scripts simplify local setup and CI.
- Related changes can be reviewed together.

## Negative consequences

- Workspace configuration and package boundaries add setup overhead.
- Shared contracts can become a dumping ground if their scope is not constrained.
- A single repository can couple release cadence for independently deployable apps.

## Conditions for reconsidering

Reconsider if apps need independent ownership/release at meaningful scale or workspace coordination becomes a demonstrated burden. Split shared contracts only with a clear versioning and distribution plan.
