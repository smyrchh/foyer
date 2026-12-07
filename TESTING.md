# Testing

Run `npm run test` for workspace Vitest suites. The web suite tests file capability checks, sampled fingerprints, media matching, subtitle SRT/VTT parsing, conversion, invalid timestamps, cue ordering, offsets, file matching and Blob URL cleanup, server clock offset, drift correction, revision rejection and room entry. The server suite tests in-memory state transitions and a local Socket.IO server for host readiness, media/subtitle selection, invalid payloads, host authorization, participant readiness, stale subtitle revisions and late-join synchronization. Contracts tests validate room, media, playback and subtitle payloads. The health endpoint test uses Supertest.

These are automated unit and Socket.IO protocol tests. They do not decode real video files or prove cross-browser playback timing. Browser automation is unavailable in the current environment, so use this manual check before release:

1. Start Supabase-backed local development with `npm run dev` and open the site in two independent browser profiles (a third profile can test late joining).
2. In profile one, enter a name, create a room and choose a browser-playable MP4 or WebM file.
3. Copy the invite link, open it in profile two, enter a different name, join and select the same local file.
4. Confirm both participants show Ready. Select a different file in profile two and confirm it shows File mismatch and does not start on the next host play.
5. Use host play, pause and seek; compare both videos. Allow for network and decoder differences. Verify large drift is corrected after a sync interval.
6. Open profile three while the host is playing, join, select the same file and verify it seeks to the current room position.
7. Replace the host media and confirm readiness resets, then choose matching files again.
8. Refresh a participant and confirm they are asked to select their local copy again and resynchronize.
9. Have the host select an SRT subtitle file and have each participant select their local copy. Confirm matched participants show subtitle readiness and a changed file shows a mismatch.
10. Play, pause and seek while captions are enabled. Adjust the subtitle offset locally, turn captions off and back on, then replace/remove the host subtitle track.

Real Supabase room creation still requires the configured project/migration and anonymous sign-ins. Socket.IO playback/subtitle integration tests use an in-memory room snapshot and do not claim real Supabase, video decoding or native browser caption rendering. The subtitle component test verifies URL lifecycle with a mocked browser URL implementation; it is not an actual rendering test.
