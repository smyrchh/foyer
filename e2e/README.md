# Browser integration tests

Run from the repository root with Node 22.23.4 and npm 10 or 11:

```sh
npm ci
npx playwright install chromium
npm run test:e2e
npm run test:e2e:ui
npm run typecheck:e2e
npx playwright show-report
```

The first run downloads Chromium. Linux CI uses `npx playwright install --with-deps chromium`. The committed workflow runs the suite and retains failed traces and participant screenshots for seven days. No retries hide intermittent failures. Reports are ignored by Git. `npm test` still runs Vitest; browser tests are a separate command.

## What runs

Playwright starts a local Supabase HTTP fixture on 54329, the **unchanged production Express/Socket.IO entry point** on 4311, and Vite on 4173. Existing processes on these ports cause failure rather than being reused. Every scenario creates separate browser contexts with separate authentication storage. Two contexts exercise playback; three/four exercise host transfer and capacity. Contexts and servers close at the end.

The frontend uses its real Supabase client and anonymous sign-in flow. The fixture supplies HTTP identity and room RPC responses. Room events, membership checks in Socket.IO, Zod validation, playback/subtitle stores, file hashing, object URLs, browser decoding and native caption cues execute real application code. No production test hooks or auth bypasses were added.

**The default fixture does not execute PostgreSQL migrations, verify JWT signatures, enforce RLS, implement lease expiry, or prove database transaction locking.** Its room responses model explicit joins/leaves and brief disconnections. Passing fixture capacity/host-transfer scenarios verifies application integration with those responses, not the SQL implementation. Keep the existing protocol and unit tests alongside this suite.

## Scenarios

- Create and invite-link join with independent identities.
- Two matching local videos: decoder progress, host play/pause, synchronized seek, and correction after injecting four seconds of drift without another command.
- Missing local file, unsupported extension, decodable different bytes, corrupt container, and recovery using the same bytes under a different filename.
- Matching and mismatched SRT files; actual native active cues before and after a synchronized seek.
- Temporary network interruption with local File/object URL retained, followed by convergence to a seek issued while offline.
- Reload with identity restored, no retained File handle, reselection and position recovery.
- Host leaves, viewer gains working controls, last member leaves, and later join is rejected.
- Three-person capacity and a fourth rejected participant; nonexistent room.
- Invalid auth token, authenticated socket outside the room, and attempted viewer playback commands rejected server-side. These adversarial socket connections supplement the browser scenarios.
- Uncaught page errors fail the test; decoder-error UI is exercised deliberately.

The browser launch enables autoplay to isolate synchronization from gesture policy. Decorative effects use reduced motion. This is Chromium desktop coverage, not visual approval of the redesign, mobile/touch coverage, Safari/Firefox coverage, sound-output verification, or default autoplay-policy verification. Caption assertions inspect native `activeCues`; they do not assert subtitle pixels in screenshots. Seeking uses the accessible range input and its commit event.

## Dedicated Supabase integration run

For the Docker-backed local instance, follow [local Supabase setup](../supabase/README.md), including its observed port-binding limitation, and run `npm run test:e2e:local`. This reads local keys automatically and runs the browser suite plus PostgreSQL tests for concurrent joins, denial of direct client table/RPC access, disconnect lease expiry, host transfer and room closure. No production keys are needed. Local failure traces contain disposable local session tokens and should still stay out of Git.

The same suite can use a disposable **non-production** Supabase project instead of the HTTP fixture. Apply `supabase/migrations/202612070001_room_management.sql` and enable Anonymous Sign-ins first. Provide these variables through your shell or CI secret store:

- `E2E_SUPABASE_URL`
- `E2E_SUPABASE_PUBLISHABLE_KEY`
- `E2E_SUPABASE_SECRET_KEY` (server only)

Then run `npm run test:e2e`. All three variables are required when the URL is set. Application `.env` files are not used to choose the test backend, and explicit frontend variables override Vite's local values. The test server receives the secret; the browser receives only the publishable key. Never point this suite at production. It creates anonymous users and room records; explicit leave closes rooms but does not delete their rows or auth accounts. Use a disposable project and its normal retention/cleanup process. Failure traces can contain test session tokens, so treat artifacts from this mode as private.

The suite has now run against Docker Supabase with the actual repository migration. Table/RPC permission checks, concurrent joins, disconnect lease expiry and explicit room closure passed. These permission checks establish denial of direct client access; they are not an exhaustive RLS policy audit. No hosted staging or production run has been performed.

## Media fixtures

`fixtures/sample.webm` is an original synthetic 30-second, silent VP8 test pattern, approximately 336 KiB. No movie or third-party clip is included. Reproduce with FFmpeg (not needed to run tests):

```sh
ffmpeg -f lavfi -i testsrc2=size=160x90:rate=12 -t 30 -c:v libvpx -b:v 90k -an e2e/fixtures/sample.webm
```

`captions.srt` contains two original cues. Mismatch and corruption fixtures are constructed in memory. Media is selected through real file inputs and stays local to each browser.

## Remaining release checks

Use two physical devices with default autoplay settings and real compatible MP4/WebM files. Check audio output, slow networks, subtitles visually, fullscreen/PiP, mobile controls and browsers besides Chromium. Hosted configuration and an exhaustive security audit remain separate checks. The first foundation does not test music queues, decorative interactions, backend restart persistence, or production deployments.

## Recorded implementation validation

On December 10, 2026, the final local run on macOS with Node 22.23.4 and Playwright 1.65.2 passed all seven Chromium scenarios in 35.2 seconds using the HTTP fixture. The existing Vitest suites passed 54 tests (30 frontend, 20 backend, four contracts). Lint, application and E2E type checks, and the production build passed. The build used placeholder HTTPS endpoints and a public build-only key; these assets are not deployable configuration. Vite retained its existing warning for the approximately 633 kB main JavaScript chunk. GitHub Actions and dedicated Supabase execution were configured but not run remotely. No application source or database migrations changed in this increment.

References: [Playwright browser isolation](https://playwright.dev/docs/browser-contexts), [managed test servers](https://playwright.dev/docs/test-webserver), and [file inputs](https://playwright.dev/docs/input#upload-files).

On December 11, 2026, `npm run test:e2e:local` passed all **nine** tests in **55.9 seconds** against real Docker Supabase (CLI 3.6.0, PostgreSQL 17), using Node 22.23.4. The existing 54 Vitest tests and production build also passed during this local-setup increment. The stack was stopped afterward because of the documented port-binding limitation; data was preserved. Production was not contacted. No application source or migration was changed.

### Media engine fixtures

The older sample.mkv is silent VP8. The new Vorbis case uses a separate fixture. Recreate the added media with FFmpeg from the repository root.

```sh
ffmpeg -i e2e/fixtures/sample.webm -f lavfi -i sine=frequency=220:sample_rate=48000 -t 8 -c:v copy -c:a libvorbis e2e/fixtures/vp8-vorbis.mkv
ffmpeg -f lavfi -i testsrc2=size=128x72:rate=5 -f lavfi -i sine=frequency=440:sample_rate=48000 -f lavfi -i sine=frequency=880:sample_rate=48000 -i e2e/fixtures/captions.srt -t 75 -map 0 -map 1 -map 2 -map 3 -c:v libx264 -crf 38 -g 10 -c:a:0 aac -b:a:0 32k -c:a:1 ac3 -b:a:1 48k -c:s srt -metadata:s:a:0 language=eng -metadata:s:a:1 language=fra -metadata:s:s:0 language=eng e2e/fixtures/tracks.mkv
```

Chromium tests selectively deny native Matroska support or VP8 playback declarations to exercise other capability paths. The files, WebCodecs, workers, SourceBuffer, native text tracks and audio analysis remain real. These capability profiles do not establish cross-engine support. See [media engine](../docs/MEDIA_ENGINE.md).

## Peer transfer harness

`transfers.spec.ts` uses the same authenticated app and test supervisor. A test-only loopback STUN Binding responder listens on UDP 4313. Chromium gets local-network permission and local ICE flags only for this spec. The production browser does not get those overrides. Private sessions use disposable credentials. For benchmarks above 512 MiB the suite launches two temporary persistent Chromium profiles for disk-backed OPFS. No user profile is used.

`transfer-probe.ts` wraps real peer channels for counters, intentional corruption, explicit close, disk delay and injected write errors. It records counters and timings without retaining payloads. A drop test waits for an observed close, another open and further committed bytes. The ICE restart case injects a connection-state notification, then checks real renegotiation on both peers. The supervisor's backend restart separately checks that a surviving WebRTC channel keeps working. The two-profile restart case terminates both browser processes and reopens the same disposable profile directories. The HTTP fixture has a test-only expiry operation. The expiry injection case is skipped with a dedicated Supabase backend.

See [testing instructions](../TESTING.md) for benchmark settings and forced relay. Keep test artifacts private. Only use disposable files, accounts, profiles and credentials. The benchmark creates a sparse deterministic MP4 with an additional free box and may need multiple times the file size for OPFS, browser downloads, profile caches and test output.
