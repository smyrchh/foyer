# Features

## Implemented
- Supabase anonymous-auth session restoration/creation in the frontend, plus JWT verification middleware on Socket.IO connections.
- Room creation/join/leave/sync event handlers, PostgreSQL RPC migration, lease renewal and disconnect grace logic.
- Room entry form, invite route, participant lobby, presence display, host badge and copy-link action.
- Responsive Afterhours design system and cinematic landing page, including decorative watch-room preview and mobile navigation.
- npm workspaces for web, server, and contracts.
- Minimal React/Vite app scaffold with Router dependency and Tailwind Vite integration.
- Express `/health` endpoint and Socket.IO server initialization with origin configuration.
- Shared Zod room ID and username validation primitives.
- Vitest workspace configuration and initial contract/server tests.

## In progress
- Phase 1 needs the database migration applied before room RPCs can run end to end. Supabase environment variables are configured locally, but the read-only RPC probe reports that this migration is not applied.

## Planned
- Playback synchronization and media-provider integration.
- Ephemeral room chat.
- Production deployment after provider evaluation.
