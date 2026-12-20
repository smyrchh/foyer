# Testing

## Automated browser foundation

Run `npm run test:e2e` after `npx playwright install chromium`. See [e2e/README.md](e2e/README.md) for setup, scenarios, CI, fixture boundaries, and the optional dedicated Supabase run. This suite exercises real Chromium decoding and native captions with independent browser contexts and the real Socket.IO backend. Its default Supabase HTTP fixture does not verify PostgreSQL/RLS/lease behavior. The historical verification notes below describe earlier checks; the committed browser suite now makes the core video scenarios repeatable.

## Public landing page

Run `npm run test:e2e -- landing.spec.ts` for the captioned local playback demo, keyboard navigation, reduced motion, viewport widths from 320 to 1440 pixels and pasting an invitation into a second browser context. The demo test checks for auth, database and room traffic in a fresh context. The wider room suite covers compact invitations, rejoining and forgetting a room.

## Frontend redesign checks

- Check the landing form at desktop and phone widths, including keyboard focus, name validation, create and invite-link joining.
- Check that the landing preview loads only the poster before play or seek. Toggle CC, seek, replay and scroll offscreen. The two timestamps should agree and playback should pause out of view. Verify the compact player stays clear of subtitle settings and the timeline when switching back to Watch.
- Drag the cat with mouse and touch, release outside its original bounds, cancel a drag, resize the viewport, and reload. Verify clamped/persisted position, short-click petting versus actual dragging, arrow-key positioning, eye following, variable blinking, and Cat off/on. Autonomous walks must stop before controls.
- In a room, switch repeatedly between Watch and Music and confirm that the original media elements and playback continue. Check host-only video controls and participant readiness.
- Try album artwork that is white, black, saturated, highly detailed and absent. Text and controls should remain readable; artwork remains local.
- Try the optional ambient video light with bright, dark and quickly changing scenes. It must stay outside the picture and leave subtitles readable; turn it off to compare.
- Check the cat toggle, reduced-motion setting, fullscreen and background-tab behavior. No decorative control should cover the player or the room-entry fields.
- Use two browser sessions with matching local audio, video and subtitle files to verify synchronization, seeking, reconnection and explicit room exit. Automated tests do not establish real browser playback synchronization.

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

## Verification on the media feature branch

Two isolated headless Chrome contexts used the application with local identity and room fixtures and the real Socket.IO media handlers. A tagged MP3 with embedded PNG cover played in both contexts. The mini-player retained the same playing audio element on navigation and the second browser followed a pause. In a WebM test, advancing one local decoder by four seconds was corrected at the next unchanged-revision sync. Both native text tracks reported the matching SRT cue active. Restarting the fixture Node process cleared its old video/music state. The local Supabase recovery scenario separately verifies the durable MKV playback and subtitle snapshot through a hard process restart. The listening page fit a 390-pixel viewport. The smoke test enabled autoplay in Chrome. Real Supabase leases, default autoplay restrictions, other browser engines, PiP and device-specific codecs still need manual acceptance.

The final workspace checks used Node 22.23.4. Type checking and lint passed. Vitest passed 48 tests (24 web, 20 server, 4 contracts). The production build passed with temporary HTTPS fixture URLs and a build-only public key. Vite reported a main JavaScript chunk of about 586 kB before gzip. Use production environment values when building deployable assets.


## MKV and recovery coverage

`npm run test` includes bounded EBML inspection and snapshot recovery tests. The local integration command starts isolated Supabase, the application and Chromium: `npm run db:local:start` then `npm run test:e2e:local`. It runs two-browser room flows, database CAS/authorization/expiry checks, copy-only remux/decode for VP8/Vorbis and H.264/AAC Matroska fixtures, unsupported MPEG-2 rejection, cancellation/quota/disk failures, and a hard backend restart while matching MKV files and SRT captions are active. The test supervisor uses a test-only loopback control port 4312 to kill and restart the backend; it is not part of production. Stop the local stack with `npm run db:local:stop`.

The large-file inspector test uses a virtual 8 GiB Blob and verifies that only bounded EBML metadata ranges are read. Remux output is streamed to browser OPFS rather than assembled as a JavaScript byte array. Browser support and free disk quota still cap practical file sizes. These tests do not cover every codec, browser engine, hardware decoder, or actual multi-gigabyte remux duration. Embedded subtitle streams are detected but are not remuxed; use the existing external local SRT/WebVTT workflow.

## Room controls and decoder recovery

Run `npm run test:e2e` for Chromium with the HTTP fixture or `npm run test:e2e:local` with the local Supabase stack running for real database coverage including expired rejoin. The suite includes compact invitations, local reselection, desktop focus/fullscreen and keyboard handling, narrow portrait and landscape layouts, viewer resync, and two-participant seek recovery. One decoder test deliberately holds the first seek at HAVE_METADATA. The real MP4 and MKV tests separately check decoded frames after large seeks.

For device verification, open the invitation on a second device, select the same original movie, and verify native captions stay above the controls. Try a long seek during playback, a second seek while the first is pending, and Sync now as the viewer. Compare revision and position on both devices. Check OS sharing, mobile fullscreen, host-only commands and the local reload action with the affected movie. A successful synthetic test cannot establish compatibility for every codec, index or device.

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

The default direct suite uses a test STUN responder on loopback. To force relay, set E2E_TURN_URLS to an approved test TURN service, provide E2E_TURN_SECRET via a private environment variable and set E2E_TURN_RELAY_ONLY=true. The smoke test checks the selected candidate type. Do not commit credentials or share traces. E2E_STUN_URLS overrides the test STUN responder. For a controlled window comparison set VITE_TRANSFER_WINDOW=1 and repeat the same size with the default window of three. The current test closes the receiver channel after at least half the file has committed for sizes above 512 MiB. Shorter benchmarks force an early interruption. Keep network, fixture size, profile mode and tracing consistent.

The test probe observes actual channel opens and closes, counts application payload bytes and records offsets below the last acknowledged boundary. It forces a real channel close, then requires a new channel and new verified progress. Ordinary offline emulation alone is insufficient. A separate test kills the local Socket.IO process and expects an existing channel to survive the short outage. Byte comparisons use an exported original and an independent Node digest for larger files. The large MP4 is a playable synthetic six-minute fixture padded with a deterministic free box. It exercises large byte offsets and sustained delivery without representing the decode load of a high-bitrate feature film.

### Measurements on 20 December 2026

These are development measurements on one macOS arm64 machine with Node 22.23.4 and Chromium 159.0.8154.6. Playwright drove separate authenticated profiles using the local HTTP Auth and room fixture, the application server, native RTCDataChannels and real OPFS. The fixture checks session identity at the HTTP boundary. It does not exercise hosted Auth, PostgreSQL or RLS.

The final run of `E2E_TRANSFER_MIB=2048 npm run test:e2e -- --trace off` passed all 67 fixture-backed cases in 8.8 minutes, including 18 transfer cases. A separate forced-relay run passed six transfer scenarios. Vitest passed 95 tests. TypeScript checks for the app and E2E suite, lint and the production build passed. The build used placeholder HTTPS endpoints and retained Vite warnings for the main and preparation chunks.

The acceptance timer starts just before opening the recipient drawer and stops on visible completion. Effective throughput includes negotiation, the forced interruption, disk writes, resumption and final verification. Source hashing, the additional first-use disk check, export, independent digest comparison and playback occur outside that timer. Recovery measures time from the channel break to an ACK beyond the prior committed total. Extra bytes count application file payload above the original size. They exclude headers, SCTP retransmissions and TURN overhead.

| Route and configuration | Size | Source hash | Accept to completion | Effective MiB/s | Final verification | Recovery | Extra payload |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Direct, 256 KiB watermark and strict commits | 2 GiB | 54.67 s | 120.24 s | 17.03 | 54.17 s | 1.95 s | 1.31 MiB |
| Direct, initial 1 MiB watermark | 2 GiB | 54.69 s | 125.98 s | 16.26 | 54.37 s | 1.12 s | 1.53 MiB |
| Forced TURN, 256 KiB watermark | 48 MiB | 1.87 s | 10.30 s | 4.66 | 1.30 s | 0.98 s | 2.13 MiB |

The final direct run closed the receiver channel after 1,031 MiB had committed. It resumed on a new connection and sent zero file payload below the captured boundary. The 1.31 MiB extra was in the outstanding tail. The saved download matched the original's independent Node SHA-256. The recipient selected **Prepare video** and Watch reported readiness and advanced past one second. The complete test took about four minutes.

Page heap plus backing storage reached sampled highs of 117.2 MiB for the sender and 85.3 MiB for the receiver. The receiver's main-thread TaskDuration increased by 7.23 s. Maximum observed gaps on a 50 ms timer were 93.2 ms on the sender and 120.5 ms on the receiver. The original and final scans together took 108.84 s, making the integrity cost significant on a fast local network.

The earlier direct and forced TURN runs used an early interruption. Both observed two channel opens, zero payload sent again below the saved ACK boundary, matching independent SHA-256 on the downloaded file and advancing video time in Watch. The initial 2 GiB run sampled sender and receiver page heap plus backing storage at up to 108.0 and 85.1 MiB. The receiver's main-thread TaskDuration increased by 8.41 s. A 50 ms timer observed maximum gaps of 94.7 ms on the sender and 84.6 ms on the receiver. The TURN smoke test used a temporary authenticated loopback Pion relay and checked the selected route. It cannot predict WAN or provider performance.

The benchmark samples CDP Runtime.getHeapUsage every 250 ms during acceptance through completion. The regression budget is 256 MiB per page for these samples. It also tracks Chromium's reported JavaScript heap on a 50 ms timer. These measurements miss short peaks and exclude separate workers, native transport, decode, OS and filesystem caches. TaskDuration measures main-thread work, not total process CPU usage. Timer gaps include page setup and playback. No claim is made about a hard process memory bound or device battery use.

### Watermark comparison

Three direct 128 MiB runs per configuration used the same 1 MiB blocks, 32 KiB frames and forced close with tracing disabled. For reproduction, set E2E_TRANSFER_MIB=128, VITE_TRANSFER_WINDOW and VITE_TRANSFER_BUFFER_KIB on the large MP4 command and add --repeat-each=3. The low watermark is half the high value. The browser can queue one more frame than the threshold.

| Credits | High / low | Median effective MiB/s | Median extra MiB | Largest observed sender queue |
| ---: | ---: | ---: | ---: | ---: |
| 3 | 1024 / 512 KiB | 8.63 | 1.47 | 1.03 MiB |
| 3 | 256 / 128 KiB | 9.30 | 0.69 | 0.28 MiB |
| 1 | 256 / 128 KiB | 13.51 | 1.00 | 0.28 MiB |

In two three-person runs, the recipient with 500 ms of injected worker delay per block had committed 5 MiB and 6 MiB respectively when the other completed 16 MiB. Both recipients’ exports matched the source in each run.

The smaller watermark reduced queued data and the interrupted tail with three credits. It is the new default. One credit was fastest on loopback and is worth testing on constrained devices. The default retains three credits because a single outstanding request stalls for every round trip and disk commit. No WAN optimum was measured. These comparisons preceded the switch to strict IndexedDB write durability.

An early multi-gigabyte trial in an ephemeral browser context failed before completion despite an apparently sufficient quota. A second long development trial was interrupted by page reloads. The E2E server disables file watching and HMR to isolate intentional restarts. Use normal disk-backed profiles for large files. Private mode capacity and restart persistence are unverified. No separate-network, Firefox, Safari, mobile, hosted Supabase or production deployment results are implied.

### Device and network release checks

1. Use two independent profiles on different devices, first on the same Wi-Fi, then separate Wi-Fi and mobile networks. Test Chromium, Firefox, Safari and mobile variants over HTTPS with normal permissions and autoplay settings. Record the exact builds, codecs, storage estimates, device memory and ICE route. Confirm an unsupported browser explains why it cannot receive.
2. Share a movie, a subtitle and an audio track. Reject one offer and verify no payload. Accept another, play a separate source during transfer and navigate between Watch and Music. Confirm keyboard focus returns after Escape. Check focus mode, fullscreen, landscape and the phone sheet.
3. Disconnect the active network interface, switch Wi-Fi to cellular and use platform network conditioning for delay and packet loss. Confirm the selected pair or channel actually disconnects in WebRTC diagnostics. Check new ICE candidates, recovery time, committed totals and duplicate tail. Repeat while both peers are disconnected for over 20 seconds and after a full browser restart. Rejoin with the same identity and select a wrong original before the correct one.
4. Retry with low disk space and cleared site storage, then test cancellation during hashing, writing and verification. Inspect storage after removal and after the documented cleanup periods. Verify the sender's original digest and the saved recipient digest externally. Test codec rejection and a successful video seek after preparation.
5. Force the relay through both UDP and TCP/TLS, deny access to one transport, run beyond credential expiry and inspect relay bandwidth. Repeat with two recipients at different rates and a host handover. Expire the room and confirm a new offer in an authorized room is required.
