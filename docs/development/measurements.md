# Local measurements

20 December 2026 · macOS 27.0.1 arm64 · Node 22.23.4 · npm 11.6.2 · Playwright Chromium 159.0.8154.6. Single machine, loopback Socket.IO, local HTTP Auth/RPC fixture and loopback STUN. Default direct connection and transfer settings. No WAN latency, packet shaping or TURN. Individual observations from a development machine, with other processes running. Repeat on target devices before drawing conclusions.

## Interrupting a 2 GiB transfer

```sh
E2E_TRANSFER_MIB=2048 npm run test:e2e -- e2e/transfers.spec.ts -g 'large MP4' --trace off
```

Two independent Chromium profiles transferred a deterministic 2,048 MiB MP4. A six-minute playable fixture was extended with a sparse free box. The [probe](../../e2e/transfer-probe.ts) observes real channel frames and acknowledgements. The [test](../../e2e/transfers.spec.ts) switches Watch → Music, closes the receiving channel after 1,032 MiB committed, requires another channel to open, switches back, exports the file, compares independent SHA-256 digests, prepares the video and checks playback advances.

| Observation | Result |
| --- | ---: |
| Send to pending offer, including source hash | 28.44 s |
| Accept workflow through completed status, including interruption and final check | 64.21 s |
| Effective payload divided by that interval | 31.89 MiB/s |
| Channel close to first ACK beyond checkpoint | 1.31 s |
| Last nonzero ACK to completion message | 27.96 s |
| Payload below recorded checkpoint after interruption | 0 B |
| Extra application payload above file size | 1 MiB |
| Maximum sampled page heap plus backing storage, sender / receiver | 158.5 / 83.6 MiB |
| Receiver main-thread task duration increase | 3.72 s |
| Largest gap on a 50 ms timer, sender / receiver | 315 / 324 ms |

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
