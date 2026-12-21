# From a local file to a frame

```mermaid
flowchart TD
  Local[File picker or drop] --> Inspect
  Transfer[Completed transfer] -->|Prepare video| Inspect
  Verified[Committed MP4 blocks] --> Gate{Compatible metadata and tracks?}
  Gate -->|Yes| Copy
  Gate -->|No| Transfer
  Inspect[Validate and inspect original] --> Sample[Sample original for matching]
  Inspect --> Probe{Native track combination usable?}
  Probe -->|Yes| URL[File object URL]
  Probe -->|No| Plan[Probe MSE and available codecs]
  Plan --> Copy[Remux compatible tracks]
  Plan --> Convert[Decode and encode selected tracks]
  Plan --> Fallback[Eligible MKV disk fallback or error]
  Convert --> MSE[MediaSource and SourceBuffer]
  Copy --> MSE
  URL --> Video[HTMLVideoElement]
  MSE --> Video
  Sample --> Ready[Room readiness]
  Video --> Ready
  Text[SRT, VTT or supported MKV text] --> Cue[Local WebVTT track]
  Cue --> Video
```

1. [Selection](../../apps/web/src/features/playback/media.ts) checks type, non-empty size, name length and finite duration up to 24 hours. A renamed copy can match. Size, MIME type and sampled fingerprint must agree and duration must be within 0.5 seconds. The sample hashes an eight-byte size and the first and last 64 KiB. A change in the unsampled middle can go unnoticed. [Transfer verification](p2p-transfer.md) covers the whole original.
2. [Preparation](../../apps/web/src/features/playback/engine/prepare.ts) probes browser support. [The planner](../../apps/web/src/features/playback/engine/plan.ts) minimizes re-encoding and prefers preserving video on ties. Remuxing changes the wrapper. Converting changes a stream and costs CPU, time and potentially quality. A local audio choice leaves the shared identity alone.
3. The streaming worker supplies fragments to Media Source Extensions. The player manages buffered ranges and evicts old data. A seek outside the useful buffer can start another preparation pass. A copy-only disk fallback can require space for a second file. Selection changes cancel obsolete work. Object URLs belong to their local source or track and must be revoked on replacement or teardown.
4. An authorized member selects a subtitle descriptor. Each tab matches local text, an explicitly received external file or supported Matroska UTF-8 text. The browser displays a native track against local video time. Offset, visibility and appearance are local. SRT/VTT input has a 1 MiB and 20,000-cue ceiling. Styled ASS, image captions and unsupported embedded tracks require external text.

See the [codec and memory reference](../MEDIA_ENGINE.md) and [engine tests](../../e2e/engine.spec.ts). A locally prepared stream can begin before conversion finishes. [Progressive delivery](progressive.md) feeds verified ranges to the remuxer. Admission also checks contiguous playable seconds, verified bytes and decoder readiness. Other transfers require full verification first.
