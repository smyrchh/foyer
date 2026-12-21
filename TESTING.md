# Testing

[Test matrix](docs/development/testing.md) · [Current measurements](docs/development/measurements.md) · [Capture workflow](docs/demo.md)

## Automated browser foundation

Run `npm run test:e2e` after `npx playwright install chromium`. See [e2e/README.md](e2e/README.md) for setup, scenarios, CI, fixture boundaries, and the optional dedicated Supabase run. This suite exercises real Chromium decoding and native captions with independent browser contexts and the real Socket.IO backend. Its default Supabase HTTP fixture does not verify PostgreSQL/RLS/lease behavior.

## Public landing page

Run `npm run test:e2e -- landing.spec.ts` for the captioned local playback demo, keyboard navigation, reduced motion, viewport widths from 320 to 1440 pixels and pasting an invitation into a second browser context. The demo test checks for auth, database and room traffic in a fresh context. The wider room suite covers compact invitations, rejoining and forgetting a room.

## Frontend redesign checks

- Check the landing form at desktop and phone widths, including keyboard focus, name validation, create and invite-link joining.
- Check that the landing preview loads only the poster before play or seek. Toggle CC, seek, replay and scroll offscreen. The two timestamps should agree and playback should pause out of view. Verify the compact player stays clear of subtitle settings and the timeline when switching back to Watch.
- Drag the cat with mouse and touch, release outside its original bounds, cancel a drag, resize the viewport, and reload. Verify clamped/persisted position, short-click petting versus actual dragging, arrow-key positioning, eye following, variable blinking, and Cat off/on. Autonomous walks must stop before controls.
- In a room, switch repeatedly between Watch and Music and confirm that the original media elements and playback continue. Check host-only and shared video presets and participant readiness.
- Try album artwork that is white, black, saturated, highly detailed and absent. Text and controls should remain readable; artwork remains local.
- Try the optional ambient video light with bright, dark and quickly changing scenes. It must stay outside the picture and leave subtitles readable; turn it off to compare.
- Check the cat toggle, reduced-motion setting, fullscreen and background-tab behavior. No decorative control should cover the player or the room-entry fields.
- Use two browser sessions with matching local audio, video and subtitle files to verify synchronization, seeking, reconnection and explicit room exit. Chromium tests use real decoders on loopback. Check other browsers and networks separately.

Run `npm run test` for workspace Vitest suites. The web suite tests file capability checks, sampled fingerprints, media matching, subtitle SRT/VTT parsing, conversion, invalid timestamps, cue ordering, offsets, file matching and Blob URL cleanup, server clock offset, drift correction, revision rejection and room entry. The server suite tests in-memory state transitions and a local Socket.IO server for host readiness, media/subtitle selection, invalid payloads, host authorization, participant readiness, stale subtitle revisions and late-join synchronization. Contracts tests validate room, media, playback and subtitle payloads. The health endpoint test uses Supertest.

These are automated unit and Socket.IO protocol tests. They do not decode real video files or prove cross-browser playback timing. Use this manual check before release:

1. Start Supabase-backed local development with `npm run dev` and open the site in two independent browser profiles (a third profile can test late joining).
2. In profile one, enter a name, create a room and choose a browser-playable MP4, WebM or compatible MKV file.
3. Copy the invite link, open it in profile two, enter a different name, join and select the same local file.
4. Confirm both participants show Ready. Select a different file in profile two and confirm it shows File mismatch and does not start on the next host play.
5. Use host play, pause and seek; compare both videos. Allow for network and decoder differences. Verify large drift is corrected after a sync interval.
6. Open profile three while the host is playing, join, select the same file and verify it seeks to the current room position.
7. Replace the host media and confirm readiness resets, then choose matching files again.
8. Refresh a participant and confirm they are asked to select their local copy again and resynchronize.
9. Have the host select an SRT subtitle file and have each participant select their local copy. Confirm matched participants show subtitle readiness and a changed file shows a mismatch.
10. Play, pause and seek while captions are enabled. Adjust the subtitle offset locally, turn captions off and back on, then replace/remove the host subtitle track.

Real Supabase room creation still requires the configured project/migration and anonymous sign-ins. Socket.IO playback/subtitle integration tests use an in-memory room snapshot and do not claim real Supabase, video decoding or native browser caption rendering. The subtitle component test verifies URL lifecycle with a mocked browser URL implementation; it is not an actual rendering test.

## Two-browser media acceptance

Use local development with a non-production Supabase project and two independent browser profiles. Keep the Network panel open in both. Use short files so track endings are easy to observe.

1. Create a room as A and join as B. Open **Listen**. As B, add two short audio files, including one tagged track with cover art. Verify metadata, queue order and missing-file status in A. Match a wrong copy, then match the same files under different names. Matching must not duplicate queue entries. Verify the artwork appears only after supplying the local file.
2. Play from B, seek from A, and check both clocks. Adjust volume and mute on one device. Navigate to Watch, then home, then back via the mini-player. Audio should continue. If the browser blocks autoplay, use the local play control. Enable the visualizer after a gesture.
3. Test move up/down, remove the active entry, select, previous/next, shuffle, and repeat off/one/all. Seek near the end with both devices ready. Verify exactly one advance or repeat. Attempt simultaneous edits from the same revision and verify the clients converge. Retry the rejected action.
4. On Watch, choose matching videos, load matching local SRT or VTT files, and test playback, seek, caption offset, color, contrast and size. Check keyboard focus, small-screen controls, cinema, fullscreen and PiP where supported. Try an unsupported codec. Music queue changes should preserve video position and subtitles.
5. Introduce drift during uninterrupted video playback (e.g. advance one local video element by four seconds using DevTools). Observe correction at the next five-second sync without touching the host controls. Disconnect a profile briefly, reconnect and check readiness, authority and resynchronization.
6. Refresh B. The queue should return but its local matching files must be selected again. Restart the **local** Node server with both browsers open. The room snapshot should recover media identity, revision, selected subtitle metadata and time; both active tabs should retain their local media URLs and be reconciled. Confirm pause and seek work after recovery. Refresh one tab and reselect its original file; it should rejoin at the recovered position. Explicitly leave and confirm audio stops and the mini-player disappears.
7. Inspect socket messages during file selection and playback. Expect metadata, IDs, readiness, commands and timestamps. Check that file contents, covers, subtitle text and Blob URLs stay local.

## MKV and recovery coverage

`npm run test` includes bounded EBML inspection and snapshot recovery tests. The local integration command starts isolated Supabase, the application and Chromium: `npm run db:local:start` then `npm run test:e2e:local`. It runs two-browser room flows, database CAS/authorization/expiry checks, copy-only remux/decode for VP8/Vorbis and H.264/AAC Matroska fixtures, unsupported MPEG-2 rejection, cancellation/quota/disk failures, and a hard backend restart while matching MKV files and SRT captions are active. The test supervisor uses a test-only loopback control port 4312 to kill and restart the backend; it is not part of production. Stop the local stack with `npm run db:local:stop`.

The large-file inspector test uses a virtual 8 GiB Blob and verifies that only bounded EBML metadata ranges are read. The legacy copy-only remux fallback writes to OPFS. The primary incremental engine feeds MSE. Browser support and free disk quota still cap practical file sizes. These tests do not cover every codec, browser engine, hardware decoder, or actual multi-gigabyte remux duration. Supported Matroska UTF-8 tracks can be extracted locally. Use external SRT or VTT for unsupported captions.

## Room controls and decoder recovery

Run `npm run test:e2e` for Chromium with the HTTP fixture or `npm run test:e2e:local` with the local Supabase stack running for real database coverage including expired rejoin. The suite includes compact invitations, local reselection, desktop focus/fullscreen and keyboard handling, narrow portrait and landscape layouts, viewer resync, and two-participant seek recovery. One decoder test deliberately holds the first seek at HAVE_METADATA. The real MP4 and MKV tests separately check decoded frames after large seeks.

For device verification, open the invitation on a second device, select the same original movie, and verify native captions stay above the controls. Try a long seek during playback, a second seek while the first is pending, and Sync now as the viewer. Compare revision and position on both devices. Check OS sharing, mobile fullscreen, restricted commands and the local reload action with the affected movie. A successful synthetic test cannot establish compatibility for every codec, index or device.

## Incremental media engine

Use Node 22.23.4, run `npm ci` and `npx playwright install chromium`, then run `npm test`, `npm run typecheck`, `npm run typecheck:e2e` and `npm run lint`. Run `npm run test:e2e` for the HTTP fixture or `npm run test:e2e:local` with the project's local Docker stack running for all cases including database checks. The long-stream test plays six minutes of synthetic video at 8× speed. For an isolated performance run use `npm run test:e2e -- e2e/engine.spec.ts`. The production build requires HTTPS endpoints and a publishable frontend key as documented in the deployment guide.

1. Run `npm run dev` with local credentials. Open two isolated browser profiles, create a room in one, and join from the other.
2. Select `e2e/fixtures/tracks.mkv` on both. Check both report Ready. Play and switch the second browser from English AAC (440 Hz) to French AC-3 (880 Hz). The audio choice stays local. Check the shared time and listen for the higher tone.
3. In Subtitles & appearance select embedded track 4 first on the host, then on the viewer. Seek to 3 and 18 seconds. Confirm the first and second cue respectively. Pause, jump between 55 and 5, and play again. Repeat with external captions.srt.
4. Try sample.webm, seek-six-minutes.mp4, vp8-vorbis.mkv, h264-aac.mkv, and unsupported.mkv. Check native vs processed status, seek from 310 seconds back to 12 on the six-minute files and check actual frame changes. Try a large real-world file with long keyframe intervals. Check several seek and track changes with developer tools open.
5. Take the viewer offline briefly, seek on the host, reconnect and compare positions. Refresh the viewer and reselect its local files. Leave the room during conversion and inspect worker lifetime, browser memory and object URL cleanup. Inspect outgoing room messages for metadata only. Repeat on real Safari, Firefox and mobile hardware with normal autoplay settings.

## Empty states and video removal

Run `npm test` for permission, stale revision, readiness, mismatch explanation and failed save regressions. With local Supabase running, use `npm run test:e2e:local -- -g "video removal|invalid invitations"` for the focused Chromium cases. Run `npm run test:e2e:local` for the complete database and browser suite. Use only a disposable local stack. The tests restart the local test server.

1. Open two independent profiles in a room. Load the same sample.webm and captions.srt. Play, then remove the viewer’s copy. Check its video disappears and the host keeps playing. Select the file again and verify local captions need reselection.
2. Open focus mode. Cancel shared removal, verify playback continues, then confirm. Check both decoders, captions and readiness clear. Reconnect and refresh. Verify the room stays empty until the host chooses another video.
3. Repeat with a solo host in fullscreen and on a narrow screen. Check the picker and exit controls remain reachable. The automated solo case also checks the released URL cannot be fetched.
4. Start a local track in Music, switch to Watch and remove video. Listen for uninterrupted audio and verify the queue is unchanged. Try a long filename, a wrong copy and a broken file.
5. Start remuxing tracks.mkv and clear the room from the host. Check that no late decoder or captions appear. The browser regression holds back the viewer worker and separately simulates a busy decoder. For hardware testing, also remove during a real long seek and check the browser’s worker and storage panels.

## Resumable transfers

Use Node 22.23.4 and the Playwright Chromium build from the lockfile. Run against the disposable local fixture. No production credentials are required. See [the harness](e2e/README.md#peer-transfer-harness) for test-only permissions and loopback ports.

```sh
npm test
npm run typecheck
npm run typecheck:e2e
npm run lint
npm run test:e2e -- transfers.spec.ts
E2E_TRANSFER_MIB=256 npm run test:e2e -- transfers.spec.ts -g 'large MP4' --trace off
E2E_TRANSFER_MIB=2048 npm run test:e2e -- transfers.spec.ts -g 'large MP4' --trace off
```

The default direct suite uses a test STUN responder on loopback. `E2E_STUN_URLS` overrides it. To test a real relay, supply either `E2E_TURN_KEY_ID` and `E2E_TURN_KEY_API_TOKEN` for Cloudflare or `E2E_TURN_URLS` and `E2E_TURN_SECRET` for coturn through a private test environment. Do not commit credentials or share traces. Relay traffic can incur charges.

```sh
E2E_TURN_RELAY_ONLY=true npm run test:e2e -- e2e/transfers.spec.ts -g 'private video request' --trace off
```

The smoke test checks the selected candidate type, compares the exported bytes and starts playback. For a controlled window comparison set VITE_TRANSFER_WINDOW=1 and repeat the same size with the default window of three. The current test closes the receiver channel after at least half the file has committed for sizes above 512 MiB. Shorter benchmarks force an early interruption. Keep network, fixture size, profile mode and tracing consistent.

The test probe observes actual channel opens and closes, counts application payload bytes and records offsets below the last acknowledged boundary. It forces a real channel close, then requires a new channel and new verified progress. Ordinary offline emulation alone is insufficient. A separate test kills the local Socket.IO process and expects an existing channel to survive the short outage. Byte comparisons use an exported original and an independent Node digest for larger files. The large MP4 is a playable synthetic six-minute fixture padded with a deterministic free box. It exercises large byte offsets and sustained delivery without representing the decode load of a high-bitrate feature film.

### Watermark comparison

Repeat the benchmark with `VITE_TRANSFER_BUFFER_KIB=256` and `VITE_TRANSFER_BUFFER_KIB=1024`, keeping room size, file, browser profiles, disk and network fixed. Compare queued bytes, payload beyond the original size, recovery latency and throughput across multiple trials. The default is 256 KiB and three receiver credits. Larger queues can mask latency and increase unfinished work. See [local measurements and limitations](docs/development/measurements.md).

### Device and network release checks

1. Use two independent profiles on different devices, first on the same Wi-Fi, then separate Wi-Fi and mobile networks. Test Chromium, Firefox, Safari and mobile variants over HTTPS with normal permissions and autoplay settings. Record the exact builds, codecs, storage estimates, device memory and ICE route. Confirm an unsupported browser explains why it cannot receive.
2. Share a movie, a subtitle and an audio track. Reject one offer and verify no payload. Accept another, play a separate source during transfer and navigate between Watch and Music. Confirm keyboard focus returns after Escape. Check focus mode, fullscreen, landscape and the phone sheet.
3. Disconnect the active network interface, switch Wi-Fi to cellular and use platform network conditioning for delay and packet loss. Confirm the selected pair or channel actually disconnects in WebRTC diagnostics. Check new ICE candidates, recovery time, committed totals and duplicate tail. Repeat while both peers are disconnected for over 20 seconds and after a full browser restart. Rejoin with the same identity and select a wrong original before the correct one.
4. Retry with low disk space and cleared site storage, then test cancellation during hashing, writing and verification. Inspect storage after removal and after the documented cleanup periods. Verify the sender's original digest and the saved recipient digest externally. Test codec rejection and a successful video seek after preparation.
5. Force the relay through both UDP and TCP/TLS, deny access to one transport, run beyond credential expiry and inspect relay bandwidth. Repeat with two recipients at different rates and a host handover. Expire the room and confirm a new offer in an authorized room is required.

## Returning rooms and watching during delivery

Run `npm run test:database` separately from `npm run verify`. See [isolated PostgreSQL setup](supabase/README.md#testing-the-durable-schema). This suite checks invitation rotation, owner succession, paused restoration after simulated inactivity, settings conflicts, rejected offline writes and cascade cleanup. The browser suite exercises the UI against a local Auth/RPC fixture. Repeat with isolated local Supabase for an integrated authorization check.

Run `npm run benchmark:progressive` with FFmpeg, libx264 and Playwright Chromium. Read [method and observations](docs/development/measurements.md#progressive-playback-on-loopback). On separate networks, repeat the same pattern with two viewers. Pause a download, seek into an unavailable range, then restart delivery. Check the independent policy, shared recovery, subtitles and deliberate pauses. Refresh each party separately and compare the exported SHA-256 with the original. Repeat with an unsupported container to check full-download fallback.
