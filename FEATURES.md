# Features

## Implemented

- Supabase anonymous-auth session restoration/creation in the frontend, plus JWT verification middleware on Socket.IO connections.
- Room creation/join/leave/sync event handlers, PostgreSQL RPC migration, lease renewal and disconnect grace logic.
- Room entry form, invite route, participant lobby, presence display, host badge and copy-link action.
- Local MP4/WebM selection, drag and drop, metadata extraction, sampled SHA-256 matching, per-participant readiness and file replacement.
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
- Production deployment: Cloudflare Pages, Render, and Supabase are selected; project dashboard configuration, domain setup, and deployment remain pending.

## Limitations

- Playback/media metadata is in the Node process memory and is lost on server restart.
- Each participant must select a local copy again after a full page refresh. Browser playback behavior still needs a real two-browser verification with representative MP4/WebM codecs.
- Subtitle metadata/readiness is also in process memory. After refresh, each person must reselect their subtitle file; actual native caption rendering across browsers still needs a browser-level check.
- A sampled fingerprint is a practical content match and can miss changes outside the sampled file chunks; it is not proof of byte-for-byte identity.
