# Testing

Run `npm test` for workspace Vitest suites. Contracts test room ID, username, and event contract primitives. The web suite checks room-entry controls and mobile navigation state. The server health route test uses Supertest. Live auth/RPC/socket integration tests require a configured Supabase project and are not yet automated. In sandboxed environments Supertest may fail with loopback `EPERM`; run it in an environment that permits local listeners. Type checking, lint, and builds are available through root scripts. Playwright multi-browser tests remain needed for the acceptance flow.
