# ADR 0006 — Deployment and scaling

- **Status:** Accepted — Cloudflare Pages, Render, Supabase

## Context

The frontend is a static browser app while the Socket.IO backend requires a persistent WebSocket-capable runtime. Managed identity and persistence are provided by Supabase.

## Options considered

- Cloudflare Pages frontend plus separate WebSocket-capable Node.js host and Supabase.
- Host the entire system on a single application platform.
- Use serverless functions for the Socket.IO authority.

## Decision

Deploy the frontend to Cloudflare Pages, the Socket.IO Node.js server to Render, and use Supabase for Auth and PostgreSQL. GitHub is the source and CI/CD provider, with `main` as production and feature branches as frontend previews. Prepare the Render service on its free plan for initial evaluation, but use an always-on plan before production availability is promised because free instances may sleep. Keep infrastructure proportional to the three-person room target; no Redis, queues, or multi-region design is approved now.

## Positive consequences

- Static frontend delivery is separated from the persistent socket runtime.
- Each service has a clear operational responsibility.
- The selected Render plan must be revisited against uptime, WebSocket reliability, and cost requirements.

## Negative consequences

- Cross-provider configuration, origins, secrets, monitoring, and deployments must be coordinated.
- The backend is a separate operational service and potential availability dependency.
- Scaling Socket.IO across multiple instances may require additional coordination if future load demands it.

## Conditions for reconsidering

Reconsider the hosting plan if required uptime, connection capacity, or recovery behavior exceeds Render's free or single-instance service. Reconsider scaling architecture only after measured capacity or reliability needs demonstrate a bottleneck.

## Unresolved

Render region, scaling behavior, and service-level operational expectations.

## Related decision

[ADR 0007](0007-peer-file-transfers.md) keeps Cloudflare Pages, Render and Supabase in place. Operators can configure external STUN and TURN through Render. Only short-lived relay credentials reach the browser. See [deployment settings](../DEPLOYMENT.md).
