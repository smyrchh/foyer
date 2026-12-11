# Features

## Implemented

- Supabase anonymous-auth session restoration/creation in the frontend, plus JWT verification middleware on Socket.IO connections.
- Room creation/join/leave/sync event handlers, PostgreSQL RPC migration, lease renewal and disconnect grace logic.
- Room entry form, invite route, participant lobby, presence display, host badge and copy-link action.
- Local MP4/WebM/MKV selection, drag and drop, metadata extraction, sampled SHA-256 matching, per-participant readiness and file replacement.
- Host-authorized synchronized play, pause and seek over Socket.IO with server revisions/timestamps, periodic drift correction, reconnect sync and late-join state.
- Local SRT and WebVTT subtitles with UTF-8 parsing, full-file SHA-256 matching, native video text tracks, per-participant readiness, local skip/enable controls, timing offset and caption-size controls.
- Responsive Afterhours design system and cinematic landing page, including decorative watch-room preview and mobile navigation.
- npm workspaces for web, server, and contracts.
- Minimal React/Vite app scaffold with Router dependency and Tailwind Vite integration.
- Express `/health` endpoint and Socket.IO server initialization with origin configuration.
- Shared Zod room ID and username validation primitives.
- Vitest workspace configuration and initial contract/server tests.

## Planned

- YouTube playback.
- Ephemeral room chat.

## Limitations

- Playback metadata and periodic position checkpoints are persisted in Supabase. Local files and per-participant readiness remain ephemeral.
- After refresh each participant must reselect the original local copy. MKV remuxing was exercised in Chromium for VP8/Vorbis WebM-in-MKV and H.264/AAC-in-MKV. Other codecs and browsers remain device dependent.
- Subtitle selection metadata is persisted; local caption files and per-user readiness are not. After refresh each participant reselects the caption file. Native caption styling varies by browser.
- A sampled fingerprint is a practical content match and can miss changes outside the sampled file chunks; it is not proof of byte-for-byte identity.

## Shared listening and player controls

- Switch between Watch and Listen in a room. Music continues in a mini-player on the watch and home routes.
- Add multiple local MP3, WAV, M4A/AAC, OGG or FLAC files, or drop them on the listening room. Use **Match my files** to supply local copies of existing entries. Both participants can edit the queue, select a track, seek, skip, shuffle the order and set repeat.
- Artwork and tags are read locally. Missing tags use the filename. JPEG, PNG and WebP covers up to 8 MiB are displayed. Decoding depends on the browser and codec. Playback volume is local. The spectrum display uses Web Audio after a user gesture.
- The video stage has elapsed/remaining time, a seek preview, volume, mute, cinema, and browser-supported fullscreen/PiP controls. Focus the video stage for Space (host play/pause), arrows (host seek ±5 s), F (fullscreen) and Escape (exit cinema). The subtitle panel includes caption size, color, contrast and local timing.
