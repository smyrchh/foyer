# Changelog

## Unreleased

- Split room entry and header rendering from the application shell. Defer authentication code for new visitors, accept compact room codes and support keyboard invitation submission.
- Restore the interactive dither at entry and add a room roster, readiness count and round-trip diagnostics.
- Pin transfer recipients, explain storage and recovery states, and distinguish verification from delivery. Keep progress visible with the drawer closed.
- Bound room and playback rate-limit history. Check RPC room snapshots before publication.
- Add a disposable development command, real two-session capture, documentation checks, and regression tests for seek and transfer behavior.

No schema changes are required for this set of changes.
