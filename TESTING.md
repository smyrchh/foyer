# Testing

Run `npm run test` for workspace Vitest suites. The web suite tests file capability checks, sampled fingerprints, media matching, server clock offset, drift correction, revision rejection and room entry. The server suite tests in-memory state transitions and a real local Socket.IO server for host readiness, media selection, invalid payloads, host authorization and late-join synchronization. Contracts tests validate media and playback payloads. The health endpoint test uses Supertest.

These are automated unit and Socket.IO protocol tests. They do not decode real video files or prove cross-browser playback timing. Browser automation is unavailable in the current environment, so use this manual check before release:

1. Start Supabase-backed local development with `npm run dev` and open the site in two independent browser profiles (a third profile can test late joining).
2. In profile one, enter a name, create a room and choose a browser-playable MP4 or WebM file.
3. Copy the invite link, open it in profile two, enter a different name, join and select the same local file.
4. Confirm both participants show Ready. Select a different file in profile two and confirm it shows File mismatch and does not start on the next host play.
5. Use host play, pause and seek; compare both videos. Allow for network and decoder differences. Verify large drift is corrected after a sync interval.
6. Open profile three while the host is playing, join, select the same file and verify it seeks to the current room position.
7. Replace the host media and confirm readiness resets, then choose matching files again.
8. Refresh a participant and confirm they are asked to select their local copy again and resynchronize.

Real Supabase room creation still requires the configured project/migration and anonymous sign-ins. The Socket.IO playback integration test uses an in-memory room snapshot and does not claim real Supabase or browser media verification.
