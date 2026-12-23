# What each check proves

Run from the root after [setup](setup.md). Stop any fixture stack first. Use a clean shell without `E2E_` or `FOYER_CAPTURE` overrides for the default suite.

```sh
npx playwright install chromium
npm run verify
```

| Command                                         | Coverage                                                                                                                                                                      |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run format:check`                          | Prettier across the repository, respecting `.gitignore`.                                                                                                                      |
| `npm run lint`                                  | ESLint across the workspaces                                                                                                                                                  |
| `npm run typecheck` and `npm run typecheck:e2e` | Strict application, contracts and browser harness builds                                                                                                                      |
| `npm test`                                      | Vitest, including real socket integrations and worker protocol cases                                                                                                          |
| `npm run test:integration`                      | Server workspace subset, including [playback](../../apps/server/src/realtime/playback.test.ts) and [private signaling](../../apps/server/src/realtime/transfers.test.ts)      |
| `npm run build:check`                           | Production compilation with inert HTTPS settings. Never publish that output.                                                                                                  |
| `npm run docs:check`                            | Relative Markdown and HTML paths, simple heading fragments and Mermaid rendering using Chromium and pinned Mermaid from npm cache. External link availability is separate.    |
| `npm run test:database`                         | Create an isolated PostgreSQL cluster, apply every migration and run [durable room assertions](../../supabase/tests/durable.sql). Requires local PostgreSQL binaries on PATH. |
| `npm run benchmark:progressive`                 | Two real Chromium peers, delayed disk writes, interrupted transport, a missing-range seek, exact export and a separate paced channel. See [measurements](measurements.md).    |
| `npm run test:e2e`                              | Chromium, real application and loopback fixture with serial tests. No hosted keys needed.                                                                                     |
| `npm run test:e2e:local`                        | Alternate run against isolated local Supabase including [database checks](../../e2e/database.spec.ts)                                                                         |
| `npm run demo:capture`                          | Overwrite the [gallery](../demo.md) with new captures. Requires FFmpeg with libx264.                                                                                          |

The [browser suite](../../e2e) uses generated fixtures. Watch tests cover admission, a fourth participant, host changes, cinema and fullscreen, stale replies, autoplay rejection, rapid commands, local stalls and backend termination. Engine tests exercise real decoders and selected capability failures. The [transfer suite](../../e2e/transfers.spec.ts) tests wrong originals, modified disk blocks, quota errors, fresh browser profiles, sender/receiver refresh, channel failure, export and playback. Closing an actual RTCDataChannel and counting new channel opens demonstrates transport interruption. Socket-only tests kill or disconnect the server independently.

```sh
npm run test:e2e -- e2e/landing.spec.ts
npm run benchmark:transfer
E2E_TRANSFER_MIB=2048 npm run benchmark:transfer -- --trace off
```

Allow several times the file size for downloads, OPFS and profile data. The large run generates a deterministic MP4 with a sparse free box. It tests byte delivery and bounded application memory, not decoding a two-hour movie. See [measurements](measurements.md), [network and relay procedures](../../TESTING.md#resumable-transfers) and [fixture generation](../../e2e/README.md). Treat Playwright traces and failure artifacts as sensitive. They can contain sessions, names, SDP and file paths. CI runs the default fixture suite. CI also runs the isolated PostgreSQL test with stub Auth roles. Full Supabase Auth and PostgREST require the separate local stack.
