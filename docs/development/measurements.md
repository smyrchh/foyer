# Local measurements

20 December 2026 · macOS 27.0.1 arm64 · Node 22.23.4 · npm 11.6.2 · Playwright Chromium 159.0.8154.6. Single machine, loopback Socket.IO, local HTTP Auth/RPC fixture and loopback STUN. Default direct connection and transfer settings. No WAN latency, packet shaping or TURN. Individual observations from a development machine, with other processes running. Repeat on target devices before drawing conclusions.

## Interrupting a 2 GiB transfer

```sh
E2E_TRANSFER_MIB=2048 npm run test:e2e -- e2e/transfers.spec.ts -g 'large MP4' --trace off
```

Two independent Chromium profiles transferred a deterministic 2,048 MiB MP4. A six-minute playable fixture was extended with a sparse free box. The [probe](../../e2e/transfer-probe.ts) observes real channel frames and acknowledgements. The [test](../../e2e/transfers.spec.ts) switches Watch → Music, closes the receiving channel after 1,032 MiB committed, requires another channel to open, switches back, exports the file, compares independent SHA-256 digests, prepares the video and checks playback advances.

| Observation                                                                      |           Result |
| -------------------------------------------------------------------------------- | ---------------: |
| Send to pending offer, including source hash                                     |          28.44 s |
| Accept workflow through completed status, including interruption and final check |          64.21 s |
| Effective payload divided by that interval                                       |      31.89 MiB/s |
| Channel close to first ACK beyond checkpoint                                     |           1.31 s |
| Last nonzero ACK to completion message                                           |          27.96 s |
| Payload below recorded checkpoint after interruption                             |              0 B |
| Extra application payload above file size                                        |            1 MiB |
| Maximum sampled page heap plus backing storage, sender / receiver                | 158.5 / 83.6 MiB |
| Receiver main-thread task duration increase                                      |           3.72 s |
| Largest gap on a 50 ms timer, sender / receiver                                  |     315 / 324 ms |

CDP samples page heap and backing storage every 250 ms. These are sampled maxima. They omit worker heaps, native RTC buffers, codecs, GPU allocations and filesystem caches. Task duration excludes worker CPU. The timer exposes noticeable scheduling gaps. This run does not demonstrate smooth interaction on a slow device. Throughput excludes the initial hash, human approval, export and preparation. The extra payload includes unfinished work around the cut. Reliable SCTP retransmissions are outside the application counter.

In the separate three-person test, each recipient received 16 MiB. The artificially delayed receiver had acknowledged 2 MiB when the other completed. A 500 ms worker delay was injected. Both exported digests matched. This exercises scheduling independence under one specific delay.

## Forced relay

A separate run used a temporary Pion TURN v4.1.4 UDP listener restricted to loopback, a fresh shared secret and relay-only ICE. Four tests passed covering a private request with a selected-route assertion, interruption and playback of a 48 MiB file, rejection before any file data and two independent recipients. The 48 MiB case took 9.07 seconds from acceptance through completion. Different fixture sizes and interruption points make this unsuitable for comparison with the 2 GiB run. Use the [relay procedure](../../TESTING.md#resumable-transfers) on an approved test relay. TCP/TLS, real NAT and carrier networks remain unverified.

## First visit and video

- Vite’s entry chunk at baseline was 630.05 kB, 182.41 kB gzip. In the final local build it was 401.62 kB, 124.02 kB gzip. The separate auth chunk was 232.71 kB. The backdrop, auth, room, worker and conversion chunks make total traffic larger. Preparation alone was 556.60 kB. Check the actual build log with `npm run build:check`.
- The [demo harness](../../e2e/capture.demo.ts) observed DOMContentLoaded at 92 ms in one fresh context using Vite, and 209 ms from setting the 12 MiB input to local Ready. These measure navigation and readiness respectively. Neither is a production paint metric.
- During 36 paired reads over 5.86 s of playback with a seek, the median absolute difference between decoder currentTime samples was 22 ms and the maximum was 23 ms. Sampling two pages is asynchronous. The clip is silent and the readings cannot establish frame or audio alignment. The capture deliberately slows disk handling during transfer and runs this playback measurement after completion.

For comparative runs keep file size, browser build, profile mode, disk space and tracing constant. Repeat across physical machines, record CPU and native memory independently, and compare direct and forced relay separately.

## Database scope

In a separate PostgreSQL 14.24 cluster listening only on a private Unix socket, all five migrations applied to an empty database with a minimal auth.users table and local role stubs. Two concurrent clients competed for the last seat. Exactly one joined and the other received ROOM_FULL. SQL assertions checked table and RPC grants, snapshot version conflicts, guest write rejection, disconnect deadlines, successor selection and access after membership or room expiry. Expiration was simulated by updating deadlines in the temporary cluster. The cluster was stopped. This leaves full Supabase Auth, PostgREST and the configured PostgreSQL 17 image for the [Docker-backed suite](../../supabase/README.md).

### Durable schema checks

On 21 December 2026, `npm run test:database` applied all six migrations in a fresh PostgreSQL 14.24 cluster. The [SQL suite](../../supabase/tests/durable.sql) simulates last departure, expired leases after a 20-day outage, queue restoration, rotated invitations, removal and conflicts. It also runs calls as the service role and tests denials as the authenticated role. Auth users and roles are local stubs. The suite never uses application credentials.

## Progressive playback on loopback

21 December 2026 · macOS arm64 · Node 22.23.4 · Playwright Chromium 159.0.8154.6. Run `npm run benchmark:progressive`. The [test](../../e2e/transfers.spec.ts) generates 105 seconds of 640 × 360 video at 24 fps with FFmpeg testsrc2, libx264, AAC tone and fast-start MP4. Two independent contexts use the local authentication fixture and real Socket.IO and WebRTC. The receiver injects a 420 ms delay per disk write to keep delivery observable. These are single-run observations on a development machine. They cannot predict internet or relay performance.

| Observation                                                            |               Result |
| ---------------------------------------------------------------------- | -------------------: |
| Original size                                                          |         27,383,968 B |
| Watch click to enabled Join playback                                   |               7.13 s |
| Watch click to observed decoded frame and playhead beyond 250 ms       |               8.09 s |
| Committed at that observation                                          | 11,655,328 B (42.6%) |
| Absolute difference of two clock samples before interruption           |                 4 ms |
| Closing the receiving channel to a new advancing ACK                   |               1.13 s |
| Seek to 85 s through observation of a frame past 84 s                  |               6.96 s |
| Waiting to playing events, including coordinated pause during the seek |  1 interval, 10.15 s |
| Acceptance through completion, including interruption                  | 18.78 s (1.39 MiB/s) |
| Last ACK to verification completion message                            |               426 ms |
| Largest sampled receiver page JS heap                                  |             42.9 MiB |
| Receiver CDP TaskDuration increase                                     |               0.60 s |
| Estimated origin usage after completion                                |         27,466,298 B |

The observation includes automated Join and Play actions and polling. A frame callback can precede the test's playhead threshold. The seek also completed before all file bytes were committed. The same MediaSource remained attached after verification and the exported file's SHA-256 matched. An ACK-to-message interval includes signaling. The storage estimate includes about 82 kB beyond the original, including other origin data. Heap and task samples exclude worker, codec and network costs. Clock samples include browser automation skew.

In a separate run the sender paced actual binary sends to 200 KiB/s with one receiver. At 4,315,296 bytes committed, 16.08 seconds separated the first and latest ACK. The viewer saw the slow connection warning with admission disabled. Releasing the limit allowed admission and a matching export. This controls application sends, without emulating packet loss, variable RTT or a cellular network. See [admission and recovery](../architecture/progressive.md).
