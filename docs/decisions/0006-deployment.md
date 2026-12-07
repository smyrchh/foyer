# ADR 0006 — Deployment and scaling

- **Status:** Accepted platform split; backend provider undecided

## Context
The frontend is a static browser app while the Socket.IO backend requires a persistent WebSocket-capable runtime. Managed identity and persistence are provided by Supabase.

## Options considered
- Cloudflare Pages frontend plus separate WebSocket-capable Node.js host and Supabase.
- Host the entire system on a single application platform.
- Use serverless functions for the Socket.IO authority.

## Decision
Deploy the frontend to Cloudflare Pages, the Socket.IO Node.js server to a separate WebSocket-capable hosting provider, and use Supabase for Auth and PostgreSQL. Backend provider selection is deferred until deployment evaluation. Keep infrastructure proportional to the three-person room target; no Redis, queues, or multi-region design is approved now.

## Positive consequences
- Static frontend delivery is separated from the persistent socket runtime.
- Each service has a clear operational responsibility.
- The backend provider remains selectable based on actual WebSocket, reliability, and cost evaluation.

## Negative consequences
- Cross-provider configuration, origins, secrets, monitoring, and deployments must be coordinated.
- The backend is a separate operational service and potential availability dependency.
- Scaling Socket.IO across multiple instances may require additional coordination if future load demands it.

## Conditions for reconsidering
Select or revisit the backend provider after comparing WebSocket support, deployment workflow, health checks, regions, limits, reliability, and total cost. Reconsider scaling architecture only after measured capacity or reliability needs demonstrate a bottleneck.

## Unresolved
Backend provider, region, scaling behavior, health-check details, and service-level operational expectations.
