# ADR 0002 — Backend: Supabase + Socket.IO hybrid

- **Status:** Accepted

## Context

The product needs managed anonymous identity and persistence plus authoritative live room communication. Supabase Realtime is not the approved room transport.

## Options considered

- Supabase Auth/PostgreSQL with a Node.js Socket.IO service for live rooms.
- Supabase Realtime for room events and presence.
- A fully custom backend for identity, persistence, and realtime.

## Decision

Use Supabase Anonymous Auth and PostgreSQL as managed services. Use a Node.js/TypeScript server, Express for minimal health endpoints, Socket.IO for all live room communication and presence, and Zod for runtime validation. Do not use Supabase Realtime for room communication.

## Positive consequences

- One explicit server authority validates commands and host permissions.
- Managed identity and persistence avoid recreating those services.
- Shared Zod contracts can validate untrusted event payloads at runtime.

## Negative consequences

- The application operates and deploys a persistent WebSocket-capable server separately from the static frontend.
- There are two service boundaries and corresponding operational/configuration work.

## Conditions for reconsidering

Reconsider if operational evidence shows the Socket.IO service is disproportionate or cannot meet reliability/cost needs, or if product requirements change the need for server-authoritative commands. Any change to realtime authority requires a new decision and security review.

## Related decision

[ADR 0007](0007-peer-file-transfers.md) uses the existing authenticated Socket.IO server to authorize and route peer signaling. Browser WebRTC carries file content independently of the server's playback commands.
