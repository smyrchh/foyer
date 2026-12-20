# Afterhours

Afterhours is a private watch-party app for groups of up to three, with anonymous identities and private room invitations. Create a room, invite friends, and synchronize local MP4, WebM or compatible MKV copies through the authenticated Socket.IO server. Participants can also [share files directly](docs/TRANSFERS.md) after explicit acceptance. The application server handles metadata, signaling and playback commands. Media bytes travel over WebRTC.

The [local media engine](docs/MEDIA_ENGINE.md) can stream prepared fragments, switch audio locally and convert incompatible tracks on supported devices. The host can select an SRT, WebVTT or embedded Matroska UTF-8 subtitle track. Each participant supplies a matching local or transferred subtitle file, and captions are rendered locally by the browser's native video text track. Subtitle contents and local paths are never sent to the server.

## Requirements

Node.js 22.23.4 and npm 10 or 11 are required. Configure the frontend and backend environment files, apply all Supabase migrations, and enable Supabase Anonymous Sign-ins. Run `npm ci`, then `npm run dev`. See [DEVELOPMENT.md](DEVELOPMENT.md) for local setup, [TESTING.md](TESTING.md) for checks and a manual two-browser playback procedure, and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for Cloudflare Pages, Render, and Supabase deployment preparation. Room metadata and versioned playback snapshots are stored in Supabase so a backend restart can recover playback. Local media remains on each device and must be reselected after a page refresh.
