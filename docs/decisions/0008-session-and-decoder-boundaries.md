# ADR 0008 — Isolate entry and decoder policy

Accepted in this overhaul.

## Context

The public demo uses one local clip. Previously its entry chunk included the authentication client even for visitors who never joined. Seek replacement decisions were interleaved with DOM reads and writes. Both made apparently small UI changes expensive to evaluate.

## Decision

Load authentication on first entry intent, invite or remembered session. Share only the in-flight anonymous sign-in promise. Keep the joined socket, music outlet and transfer provider above view switching. Evaluate seek replacement in a pure function using the last applied source, revision and sampled decoder state. The component still owns element operations, AbortControllers and cleanup.

## Alternatives and consequences

A global store would require another subscription and lifetime policy. Splitting by page would risk tearing down live resources. This approach adds a first-use chunk request and leaves a sizable playback coordinator. It gives the seek policy an isolated test surface while preserving the existing room authority. Revisit the coordinator if another decoder needs to share its side effects.
