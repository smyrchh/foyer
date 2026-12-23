<div align="center">

<img src="apps/web/public/moon.svg" width="52" alt="">

# foyer

**Watch a local film or listen to music together, in rooms of up to three.**

[Open Foyer](https://foyer-bt0.pages.dev/) · [Watch the MP4](docs/assets/together.mp4) · [Take the tour](docs/demo.md) · [Engineering notes](docs/README.md)

[![GitHub Actions CI workflow](docs/assets/ci.svg)](.github/workflows/ci.yml)

[![Two independent Chromium sessions playing the Tokyo train clip. Rin seeks and Kai follows.](docs/assets/together.gif)](docs/demo.md)

_Two browsers, two decoders. The host seeks halfway through this six-second capture._

</div>

If you both have the same file, there’s no reason to stream someone’s screen or count down to pressing play. Open a room, send the invite and choose your copies. A playback clock keeps them together. If a friend is missing the file, they can request it and accept a transfer from someone in the room.

## Inside a room

|                                       | What you can do                                                                                                                                                              |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Watch](docs/assets/watch.jpg)        | Host, shared and custom permission presets control playback. Everyone gets their own volume, captions, focus mode and supported audio tracks.                                |
| [Share](docs/assets/sharing.jpg)      | Offer a film, external subtitles, a queue track or another file to one person or everyone present. Pause and recover interrupted transfers. Save or prepare a verified copy. |
| Listen                                | Build a queue together. Match local tracks by content. Switch back to Watch while the mini-player and transfers stay mounted.                                                |
| [Reconnect](docs/assets/recovery.jpg) | Rejoin an active room, recover its video position and check local drift in Sync insights. Persistent rooms save the queue, membership and a paused position when empty.      |

The public preview uses one local timeline. The recording above uses two isolated sessions, the real socket server, local Auth/RPC fixtures and an accepted WebRTC transfer. [Capture details and footage credit](docs/demo.md).

## Run it locally

Use Node **22.23.4** and npm **10 or 11** in a POSIX shell.

```sh
git clone https://github.com/smyrchh/foyer.git
cd foyer
npm ci
npm run dev:fixture
```

Open [the local app](http://127.0.0.1:4173) in two separate browser profiles. Create a room, copy Invite into the second profile and join. Try `apps/web/public/tokyo.mp4` in both, or choose it in one and use **Share video**. After acceptance, select **Prepare video** on the other side. Try `apps/web/public/tokyo.vtt` for captions.

The fixture replaces Supabase with a disposable local HTTP service. For real PostgreSQL and anonymous Auth, follow [local database and environment setup](docs/development/setup.md). That path uses `npm run dev`. Stop the fixture before running browser tests.

```sh
npx playwright install chromium
npm run verify
npm run demo:capture    # optional, requires FFmpeg and rewrites the gallery
```

`npm run build:check` compiles with placeholder HTTPS values. Use `npm run build` with configured public values for [deployment](docs/deployment/overview.md).

## How it works

```mermaid
flowchart LR
  Pages[Cloudflare Pages] -->|React and Vite assets| A[Browser A]
  Pages -->|Static assets| B[Browser B]
  A <-->|Room events and private signals| S[Express and Socket.IO on Render]
  B <-->|Room events and private signals| S
  A -->|Session| Auth[Supabase Auth]
  B -->|Session| Auth
  S -->|Verify identity| Auth
  S -->|Membership and recovery RPCs| DB[(Supabase PostgreSQL)]
  A <-->|Accepted file bytes over WebRTC| B
  A --> MA[Mediabunny and browser media APIs]
  B --> MB[Mediabunny and browser media APIs]
```

**A paused clock and a stalled decoder are different problems.** The server timestamps authorized commands and assigns revisions. A viewer projects the target using estimated server time. Small errors settle at normal speed, moderate drift changes playback rate and large errors trigger a seek. A duplicate snapshot can correct drift without restarting an unfinished seek. [Clock math and restart sequence](docs/architecture/playback-sync.md)

**A transfer advances when data is on disk.** A receiver checks each block, flushes it to the origin-private file system and commits its checkpoint in IndexedDB before acknowledging it. On recovery it rechecks those blocks and asks for gaps. A final SHA-256 covers the original. [Protocol, flow control and failure cases](docs/architecture/p2p-transfer.md)

**Two decoders can take different paths.** One device might play Matroska directly while another remuxes locally into fragmented MP4. Room matching uses the original file. The playback representation can vary. [Media pipeline](docs/architecture/media-pipeline.md)

## What plays

| Input                                        | Typical path and limits                                                                                                                                                             |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MP4 with H.264 and AAC                       | Native playback when supported. Profile, device and browser matter.                                                                                                                 |
| WebM with VP8, VP9 or AV1 and Vorbis or Opus | Native playback or compatible WebM fragments where available.                                                                                                                       |
| MKV with H.264 and AAC                       | Native if supported, otherwise local remux to fragmented MP4 with Media Source Extensions.                                                                                          |
| Other video and audio combinations           | Capability-dependent. Selected AC-3/E-AC-3 audio can use an optional decoder. WebCodecs conversion needs suitable decoders, encoders and output. Unsupported combinations can fail. |
| SRT, WebVTT and Matroska UTF-8 text          | Local native captions. Use external text for image-based or styled subtitles.                                                                                                       |
| MP3, WAV, M4A, AAC, Ogg and FLAC             | Music playback depends on browser decoding.                                                                                                                                         |

A file extension describes the wrapper. It cannot guarantee support for the streams inside. [Compatibility notes](docs/MEDIA_ENGINE.md)

## Privacy and practical limits

- The application server handles identities, room state, filenames, matching metadata and signaling. PostgreSQL stores display names, visits, permissions, recovery data and persistent-room queues and offer history. Media files and subtitle text stay off the application server.
- Direct peers can learn network addresses. A TURN relay can carry encrypted traffic. Restrictive networks may need one. Anyone with the invite can try to join.
- Keep both tabs open. Transfers need secure browser storage and adequate quota. Data can be evicted. After a refresh the sender reselects the original. Save important copies before leaving.
- A checksum establishes consistency with the offer. Only accept files from people you trust. [Progressive viewing](docs/architecture/progressive.md) decodes committed blocks before final verification. [Security boundaries](docs/architecture/security.md)

## Read the code

```text
apps/web/src/features/   room entry, Watch, Music and peer delivery
apps/server/src/         socket handlers, authorization and state services
packages/contracts/      shared TypeScript events and Zod validators
supabase/migrations/     room leases and playback checkpoints
e2e/                     browser scenarios, synthetic media and capture
docs/                    architecture, decisions, operations and gallery
scripts/                 documentation validation
```

[Vitest and Playwright](docs/development/testing.md) cover room permissions, recovery, decoding and transfer failure injection. In a [local 2 GiB test](docs/development/measurements.md), closing the channel after 1,032 MiB committed led to zero repeated bytes below that checkpoint. The exported file matched the original and played. This was a loopback experiment.

## Direction

**Working today** — synchronized video, local captions, shared listening and resumable original-file delivery.

**Under evaluation** — browser-dependent track conversion, storage behavior and connection recovery on different networks.

**Experimental** — [watch while downloading](docs/architecture/progressive.md) for fast-start H.264/AAC MP4 on desktop Chromium. Other combinations use complete downloads.

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [MIT license](LICENSE) · [Changes](CHANGELOG.md) · [Full documentation](docs/README.md)

Foyer is licensed under MIT. Third-party code, fonts and media retain their own terms.
