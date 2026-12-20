# Local video preparation

The Watch room has one timeline and a separate media pipeline on each device. The browser selects a local source for the existing HTML video element. The host still controls the timeline. A viewer can choose another audio language without changing the host's selection or the playback revision.

## From file to frame

1. `LocalPlaybackRoom.tsx` validates the selected file type and dynamically imports `features/playback/engine/prepare.ts`. A new selection aborts outstanding inspection. A failed replacement leaves a working source available. The existing fingerprint samples the original File, including after conversion. Reopening a room after refresh requires that file again.
2. `inspect.ts` restricts the input to MP4, WebM and Matroska. Mediabunny reads Blob ranges with an 8 MiB input cache. It looks up duration in metadata first, falls back to packet timing, and samples at most 32 packets per video for average frame rate. Timing uses seconds with the per-stream tick resolution retained. Video selection uses the primary picture. Audio descriptors carry a file-relative ID, language, title, default flag, codec, channel count and sample rate.
3. `plan.ts` evaluates full codec strings for native HTML playback and MediaSource separately. Mediabunny's track.canDecode and canEncodeVideo/canEncodeAudio consult the available WebCodecs configurations and registered decoders. Native MKV also needs a first frame and a successful midpoint seek. Multi-audio files use a single selected audio stream through MSE because browser audio-track selection varies. If the primary track cannot be planned, preparation tries the other tracks. Explicit selection never silently falls back to another track.
4. Direct playback attaches the original Blob. For streaming, `stream.ts` owns a single MediaSource and SourceBuffer per source. `convert.worker.ts` gets the local File and a small recipe via structured cloning inside this browser. Only the primary video and chosen audio are muxed. Compatible combinations request forced packet copy. Mixed conversions use copy preference for unchanged streams and explicitly request the chosen encoder on incompatible ones. Check the actual rate and quality on your device before relying on conversion. No automatic video downscale is requested.
5. `messages.ts` describes the worker protocol. Each transferable write waits for acknowledgement after SourceBuffer updateend. Acknowledgements pause at 24 seconds of lead, or 8 seconds in a hidden document. Playback time and visibility events resume the worker. Old buffered data is trimmed towards 12 seconds behind the playhead on later writes. Quota pressure triggers one tighter eviction and retry. These are time targets, not byte limits. Large keyframe intervals, high bitrates, browser decoder memory and muxer fragment size affect peak memory.
6. A buffered seek reuses the existing data. Otherwise a new generation terminates the previous worker, drains any pending SourceBuffer operation, removes stale ranges and resets the parser. The new job seeks to a verified preceding keyframe. The same trim origin becomes the SourceBuffer timestamp offset so a requested time between keyframes stays on the original timeline. Queue entries and asynchronous continuations check their generation. The conversion worker never sets the playhead. A synchronous change of `currentTime` can precede delivery of `seeking`. During that interval a queued `timeupdate` or `updateend` must let the seek handler retarget the worker before comparing the new playhead to the previous buffer. Otherwise an ordinary backward seek can trip the gap check and stop the worker. Once the worker targets the requested time, the gap limit still applies.
7. Changing audio replaces only this device's source, starts near the current time and lets the player's ordinary reconciliation follow the latest accepted room state. The player owns URL revocation. Replacement, removal and exit terminate workers, abort event listeners, and dispose any disk fallback. Switching can briefly interrupt local sound and video.

## Compatibility boundaries

| Input or capability | Strategy |
| --- | --- |
| Browser-playable single-audio or silent MP4/WebM, native MKV passing probe | Direct |
| H.264 + AAC in Matroska without native container playback | Copy to fragmented MP4 if MSE supports the combination |
| VP8/VP9/AV1 with Vorbis/Opus | Prefer append-only WebM when supported |
| H.264 + AC-3 or E-AC-3 | Copy both when possible. Otherwise decode selected audio, optionally load @mediabunny/ac3, encode AAC or Opus at 48 kHz if available |
| Decodable video without a usable output combination | Try AVC or VP9 at source dimensions. Prefer copying compatible audio |
| No suitable decoder, encoder or output | Explain the unsupported combination. Try a different track, browser, or locally converted copy |
| No streaming path, compatible single-audio MKV | Legacy copy-only OPFS fallback can require space for a full local copy and a wait before playing |

Only the combinations in the testing section have automated browser evidence. Browser support can vary by build, OS, profile, bit depth, channel count and hardware. MIME probes are preliminary. Codec initialization and actual decoding can still fail. HTTPS or localhost is needed for WebCodecs and secure hashing. The optional audio extension uses WASM and a nested worker. Restrictive CSPs may prevent this. The decoder is loaded in the worker on demand. No P2P transport, URL conversion, upload service or database migration is involved.

## Subtitles and privacy

External UTF-8 SRT and VTT continue through the existing parser. Matroska headers and MP4 sample descriptions are inspected independently because this Mediabunny version provides audio and video inputs. Explicitly selecting an uncompressed S_TEXT/UTF8 track scans block headers with a 64 KiB read window and extracts timed text locally. Long files can require substantial disk I/O. Cancel extraction to stop the scan. The generated VTT uses the same 1 MiB and 20,000-cue limits and existing metadata-only matching protocol. Select the same embedded track on both devices. Tracks without durations, lacing, compressed text, styled ASS/SSA, image subtitles, embedded WebVTT and MP4 text tracks require an external SRT/VTT. Detection of a track does not imply rendering support.

Only the original media descriptor, subtitle descriptor, readiness and room commands enter the existing protocol. No packets, frames, local audio choice, file handles, object URLs or cue text belong in a room snapshot. The normal room lease, server session, revision checks and host command queue still apply. The streaming layer has no Socket.IO client, Supabase connection or timer writing currentTime.

## Engineering reference

[WatchParty PR 1065](https://github.com/howardchung/watchparty/pull/1065) and the [conversion](https://github.com/howardchung/watchparty/blob/master/src/utils/clientTranscode.ts) and [track helpers](https://github.com/howardchung/watchparty/blob/master/src/utils/mediaTracks.ts) informed copy preference, on-demand AC-3, 48 kHz audio, buffering limits and seek generations. Afterhours uses one disposable conversion worker per unbuffered target, explicit write acknowledgements, and the room's original file identity. [Range sharing](https://github.com/howardchung/watchparty/blob/master/src/utils/p2pRangeShare.ts) uses peer requests and transport backpressure. Afterhours reads each participant's own local Blob directly.

## Verification

See [testing](../TESTING.md) for the local suite and the manual watch-room procedure. Performance logs from e2e/engine.spec.ts report inspection time, time until playback starts, initial buffer fill rate, decoded audio frequency, paused seek latency and buffered spans. The CDP sample covers main page JavaScript heap only. It excludes worker heaps, native decoder memory, GPU allocations and browser caches.

### Local measurements, 16 December 2026

Chromium 159.0.8154.6, Node 22.23.4, local Docker Supabase. One complete Playwright run passed all 39 scenarios in 4.1 minutes, including four database scenarios. All 74 Vitest cases passed. The 75-second tracks.mkv is a small synthetic 128×72 clip at 5 fps. Numbers on that fixture are regression baselines only.

| Metric | H.264 + AAC copy | H.264 copy + AC-3 to AAC |
| --- | ---: | ---: |
| Inspection | 92 ms | 99 ms |
| Start to play promise resolution | 207 ms | 283 ms |
| Initial media seconds buffered per wall second, including startup | 100 | 63 |
| Four out-of-range seeks until decoder ready | 72–95 ms | 200–231 ms |
| Dominant frequency (expected 440 / 880 Hz) | 431 Hz | 883 Hz |

A separate Chromium check loaded production-built JavaScript chunks locally, timed the first requestVideoFrameCallback after beginning preparation and sought to 59 s. The first frames arrived after 153 ms and 112 ms respectively. This was a sequential warm-cache check with locally served modules, so it cannot establish which strategy starts faster on a cold network.

The six-minute H.264 fixture played to completion at 8× with no waiting events after playback began. Its buffered span peaked at 48 seconds, with the final range starting at 320 seconds. Main-page JS heap samples ranged from 9 to 12 MiB. Device memory and high-bitrate playback still need separate hardware profiling.

An additional one-off check used a 57 MiB, 160×90, 3 fps H.264/AAC Matroska test pattern lasting 7,200 seconds. Against the built remux worker, 20 pairs of seeks 10 ms apart reached their final target with readyState ≥ 2 in 62–64 ms per pair (25 ms polling). Sampled buffered spans stayed below 30 seconds. This tested widely separated timestamps and generation cancellation, not two hours of continuous playback.

## Verified transfers and future inputs

The transfer drawer can supply a completed, verified original to the same local selection handler. All preparation paths above remain local. Partial files are never attached to the video. The [range-driven input proposal](TRANSFERS.md#next-milestone--range-driven-playback) covers future Mediabunny CustomSource reads, keyframes, indexes and seek cancellation.
