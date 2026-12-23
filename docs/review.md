# Engineering review

## Before and after

Baseline `940275d` already included the peer engine, media workers, recovery snapshots and music. The review followed local main. The media and reliability branch tips had equivalent integrated trees and the resumable transfer branch was represented in main. No feature branches needed merging.

| Surface        | Before                                            | After                                                                                     |
| -------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Landing        | [Original](assets/before/landing.jpg)             | [Dither, entry actions and sharing explanation](assets/landing.jpg)                       |
| Watch          | [Original](assets/before/empty.jpg)               | [File choice and people control](assets/room.jpg)                                         |
| Transfer sheet | [Empty mobile sheet](assets/before/drawer.jpg)    | [Offer](assets/offer.jpg) · [Active](assets/active.jpg) · [Recovery](assets/recovery.jpg) |
| Narrow player  | [Synthetic test pattern](assets/before/small.jpg) | [Captioned clip](assets/mobile.jpg)                                                       |

These are live captures. The media, transfer state and viewport differ in the last two comparisons. See the [gallery](demo.md) for the complete sequence.

## Findings by risk

| Risk                                                             | Change                                                                                                   | Remaining work                                                            |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| A disappearing recipient could redirect the send control         | Preserve recipient identity, require another deliberate selection and test a departure with three people | Display names may collide. Consider short per-room identifiers.           |
| Long-lived server kept anonymous budgets indefinitely            | Sweep inactive identities, bound cardinality, test saturation and expiry                                 | Monitor contention. Limits reset per process.                             |
| Database adapter asserted the response type                      | Validate snapshot, expected room, participant fields, uniqueness and capacity before publication         | Repeat the isolated SQL checks through the complete Supabase stack.       |
| Large React shell coupled entry, authentication and presentation | Split the entry hook, landing form and header. Defer auth and coalesce in-flight sign-in.                | The playback coordinator and manager still have several responsibilities. |
| Busy decoder handling was hard to exercise in isolation          | Move seek decisions to pure code, add tests and show a queue-adjusted round trip                         | Device decoder behavior and autoplay policies differ.                     |
| Progress could suggest completion while disk checks were running | Separate checked and committed bytes, gate ETA on sustained progress, show a collapsed progress bar      | Quota estimates remain advisory and foreground operation is required.     |
| Demo control could observe stale play events                     | Sample current paused state and assert natural end before replay                                         | Continue testing rapid gestures on touch devices.                         |
| Stale guides described earlier project phases                    | Replace duplicate guides with navigational entry points and validate diagrams and paths                  | Recheck provider configuration before a release.                          |

## Verification record

| Local check                                                             | Baseline  | After changes |
| ----------------------------------------------------------------------- | --------- | ------------- |
| Lint, application and E2E TypeScript, build with temporary HTTPS inputs | Passed    | Passed        |
| Vitest across web, server and contracts                                 | 95 passed | 102 passed    |
| Chromium with local Auth/RPC fixture                                    | 67 passed | 69 passed     |
| Main entry gzip, Vite output                                            | 182.41 kB | 124.02 kB     |

A large-file run passed the 2 GiB transfer, export and playback case. That run also exposed a replay race in the separate landing demo. After fixing it, the replay test passed four repeats and the complete default-size suite passed. A separate temporary TURN run passed four cases. See [measurements and scope](development/measurements.md). Formatting is checked on selected paths. The GitHub-hosted workflow, production deployments and the full Docker Supabase stack were outside these local results.

A fresh local clone with no application environment files completed npm ci, type checking and the build with dummy public values. The [disposable development command](development/setup.md) started successfully. Two independent browser contexts joined, opened the bundled MP4 and reported ready. Local SQL checks used isolated role stubs. Provider auth and remote access policies still need release validation.

## What to discuss in an interview

Start with the difference between a live playback revision, a durable snapshot version and a file block ACK. Explain what survives a process crash, a tab refresh and origin eviction. Demonstrate the failure injection in the [transfer benchmark](development/measurements.md). Then describe what those measurements leave out.

The strongest work is the separation of authority from local decoding, crash-safe checkpoint order, genuine transport interruption and end-to-end original-file verification. React, routing, CI and a typed monorepo are useful foundations. They carry less weight than showing why a long seek can loop or why flushing before an ACK matters.

The main risks are browser coverage, large coordinator files, per-process state and high CPU or disk requirements during preparation. Prioritize a full Supabase run, separate-network relay trials and long playback sessions on real devices before making broader reliability claims.

## Suggested GitHub presentation

**Description** — Watch local movies and listen together in small browser rooms, with synchronized playback and resumable WebRTC file sharing.

**Topics** — `webrtc`, `socket-io`, `typescript`, `react`, `vite`, `supabase`, `local-first`, `watch-party`, `webcodecs`, `opfs`, `playwright`.

Use the [1280 × 640 social preview](assets/social.jpg). Check the repository’s visibility, third-party notices and licensing decision before public release.
