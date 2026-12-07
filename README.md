# Afterhours

Afterhours is a private watch-party app for groups of up to three, with anonymous identities and private room invitations. Create a room, invite friends, and synchronize local MP4 or WebM copies through the authenticated Socket.IO server. Video files remain on each participant's device; only metadata and playback commands are sent to the server.

The host can select an SRT or WebVTT subtitle track. Each participant selects their own matching subtitle file, and captions are rendered locally by the browser's native video text track. Subtitle contents and local paths are never sent to the server.

## Requirements

Node.js 22.23.4 and npm 10 or 11 are required. Configure the frontend and backend environment files, apply the room migration, and enable Supabase Anonymous Sign-ins. Run `npm ci`, then `npm run dev`. See [DEVELOPMENT.md](DEVELOPMENT.md) for local setup, [TESTING.md](TESTING.md) for checks and a manual two-browser playback procedure, and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for Cloudflare Pages, Render, and Supabase deployment preparation. Local playback state is held in server memory and resets when the Node process restarts.
