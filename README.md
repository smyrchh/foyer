# Afterhours

Afterhours is a private watch-party app for groups of up to three, with anonymous identities and private room invitations. Create a room, invite friends, and synchronize local MP4 or WebM copies through the authenticated Socket.IO server. Video files remain on each participant's device; only metadata and playback commands are sent to the server.

## Requirements
Node.js 20+ and npm are required. Configure the frontend and backend environment files, apply the room migration, and enable Supabase Anonymous Sign-ins. Run `npm install`, then `npm run dev`. See [DEVELOPMENT.md](DEVELOPMENT.md) for setup and [TESTING.md](TESTING.md) for checks and a manual two-browser playback procedure. Local playback state is held in server memory and resets when the Node process restarts.
