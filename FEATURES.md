# Features

[Two-browser demonstration](docs/demo.md) · [Compatibility](docs/MEDIA_ENGINE.md) · [Recovery](docs/architecture/p2p-transfer.md)

## Implemented

- Supabase anonymous-auth session restoration/creation in the frontend, plus JWT verification middleware on Socket.IO connections.
- Room creation/join/leave/sync event handlers, PostgreSQL RPC migration, lease renewal and disconnect grace logic.
- Room entry form, invite route, participant lobby, presence display, host badge and copy-link action.
- Local MP4/WebM/MKV selection, drag and drop, metadata extraction, sampled SHA-256 matching, per-participant readiness and file replacement.
- Permission-checked synchronized play, pause and seek over Socket.IO with server revisions/timestamps, periodic drift correction, reconnect sync and late-join state.
- [Local media engine](docs/MEDIA_ENGINE.md) with native playback, incremental remuxing, capability-based WebCodecs conversion, optional AC-3 decoding, local audio switching and embedded Matroska UTF-8 text extraction.
- Local SRT and WebVTT subtitles with UTF-8 parsing, full-file SHA-256 matching, native video text tracks, per-participant readiness, local skip/enable controls, timing offset and caption-size controls.
- Public landing page with responsive PillNav, a captioned sync demo, turntable preview, matching-file guide and FAQ. The preview shows both participants on one local timeline. Its poster and silent excerpt use [Tokyo train footage by Timo Volz](https://www.pexels.com/video/nighttime-train-movement-in-tokyo-metropolis-35488267/) under the [Pexels license](https://www.pexels.com/license/). Sample dialogue and record artwork are original. Browsing it requires no room or sign-in. New visitors start anonymous authentication when entering a name. Returning visitors with a saved name and guests following an invitation can start their session immediately.
- npm workspaces for web, server, and contracts.
- Compact invite codes and links, keyboard entry, last-room shortcut and a shared participant panel.
- Express `/health` endpoint and Socket.IO server initialization with origin configuration.
- Shared Zod room ID and username validation primitives.
- Vitest workspaces and Playwright tests with real decoders, room sockets and data channels.

## Returning to a room

- Save a display name on the home screen. Returning browsers can open saved and recent rooms. Membership belongs to the authenticated anonymous user. Clearing site data or switching devices can lose access. Transfer ownership before retiring an owner's browser.
- Choose **Room options** when creating a room. Temporary rooms expire after 12 hours and close on explicit final leave. Persistent rooms freeze their video and queue when everyone disconnects. Leaving a session frees your seat. Quitting membership removes durable access.
- In **Room settings**, manage saved status, name, coordinated buffering, grants, members and invitations according to your access. Persistent-room owners can rotate the link, transfer ownership or delete the room. A replacement playback host gains no permanent ownership.
- Choose host control, shared playback or individual permissions. The classic preset keeps shared music controls and host-led video. Playback grants never accept a transfer. Volume, captions styling, local track choice and fullscreen remain personal.
- **Watch together** pauses for sustained stalls from ready viewers. **Stay paused** keeps a deliberate pause. **Continue independently** lets the room advance while a viewer catches up.

## Device library

Open **Device library** at home or in a room to inspect received files and partial downloads. Filter by type, preview supported media, export a copy or resume in its original room. Use a verified copy in Watch or Music, or offer it again. Browser storage estimates cover this site. Choose 2, 7 or 30 days after last use. **Keep on this device** skips scheduled cleanup. Export important files in case the browser clears storage. Clearing room history and deleting a device copy are separate actions.

## Future ideas

- YouTube playback.
- Ephemeral room chat.

## Limitations

- Playback metadata and periodic position checkpoints are persisted in Supabase. Local files and per-participant readiness remain ephemeral.
- After refresh reselect external originals or reuse a retained download. MKV remuxing was exercised in Chromium for VP8/Vorbis WebM-in-MKV and H.264/AAC-in-MKV. Other codecs and browsers remain device dependent.
- Subtitle selection metadata is persisted; local caption files and per-user readiness are not. After refresh each participant reselects the caption file. Native caption styling varies by browser.
- A sampled fingerprint is a practical content match and can miss changes outside the sampled file chunks; it is not proof of byte-for-byte identity.

## Shared listening and player controls

- Switch between Watch and Music in a room. Music continues in a mini-player on the watch and home routes.
- Add multiple local MP3, WAV, M4A/AAC, OGG or FLAC files, or drop them on the listening room. Use **Match my files** to supply local copies of existing entries. By default, participants can edit the queue, select a track, seek, skip, shuffle the order and set repeat.
- Artwork and tags are read locally. Missing tags use the filename. JPEG, PNG and WebP covers up to 8 MiB are displayed. Decoding depends on the browser and codec. Playback volume is local. The spectrum display uses Web Audio after a user gesture.
- The video stage has elapsed/remaining time, a seek preview, volume, mute, cinema, and browser-supported fullscreen/PiP controls. Use Space (play/pause when allowed), arrows (seek ±5 s when allowed), F (fullscreen), V (focus), M (mute), C (captions), [ and ] (caption timing) and Escape (close panel or exit focus). The subtitle panel includes caption size, color, contrast and local timing.

## Room controls

- Use the command icon or Cmd/Ctrl+K to search actions for the current activity. Use ↑/↓ and Enter to run a command. Press ? for available shortcuts. Text fields, sliders and select menus retain their native keys.
- Invite lets members copy a room ID or a compact invitation and use the device share sheet where available. Both `/room/<uuid>` and `/r/<base64url>` carry the full private room identifier. Treat either as private. Compact URLs require a frontend with this route.
- The landing page remembers the last successful room ID on this device. Rejoining always checks the existing server membership, capacity and expiry rules. Forget removes the saved invitation and refresh marker. Leaving the last seat closes a temporary room. Reselect the original video and subtitle files after a reload.
- Sync insights shows the decoder relative to the projected position and the latest estimated network round trip. Sync now requests a fresh snapshot for this browser. It cannot change host playback. If decoding stalls, reload the local video, or try a local remux when playing native MKV.

## Empty rooms and removing video

- Without a remembered room, the home screen offers create and join. A slow initial connection shows a waiting message. An invalid invitation provides a way back to room entry.
- Watch starts with a local file picker. When the room already has a video, choose the same original file. File size, format, sampled content and duration differences have distinct messages. After a refresh, reselect the video and any captions.
- Use the trash button in the video controls. **Remove video from room** clears the shared video, playback position and subtitles. The host confirms when another member is present. **Remove local video** releases only a viewer’s copy. Selecting a matching file again follows the current room position. Both actions keep the original files, room and music queue.
- While preparing a new file, **Cancel processing** stops the local operation. It does not remove a previously selected room video. If shared removal fails, check the current selection and retry after reconnecting.
- Music distinguishes a pending queue sync from an empty queue. **Add tracks** starts the queue. **Match my files** supplies local copies of existing entries. The mini-player shows missing files and connection problems even when the track has artist metadata.

## File transfers

Use the transfer arrows to offer a file to one person, selected people or everyone currently here. Each recipient decides independently. Persistent-room members can see offer names, sizes and fingerprints even for individual offers. Watch offers **Share video** and **Request video** for the current selection. Open subtitle settings to share external SRT or VTT files. Music has a share or request button beside each queue entry. A request always leaves the owner in control of sharing.

- Review the sender, size and filename before accepting. Decline opens no WebRTC connection. Trust the person and the file before opening it.
- Follow verified bytes, rate, estimated time and connection type. Pause, resume or cancel in the drawer. Changing between Watch and Music does not stop an active transfer.
- After refresh, rejoin the same room. The sender selects the original again. The receiver checks stored blocks and requests gaps. Both pages must stay open for delivery.
- Use **Prepare video**, **Load subtitles** or **Match track** after verification. The local player still needs browser support for the selected format. For fast-start AVC/AAC MP4 on desktop Chromium, choose **Watch while downloading** and then **Join playback** after prebuffering.
- **Save to device** exports the original. Unknown file extensions gain a .download suffix. Kept copies remain accessible through Device library. **Remove** deletes the browser copy or outgoing record. Originals and separately saved downloads are untouched.
- Storage is browser-local, may be evicted, and is unavailable in some browsers and privacy modes. See [retention and recovery](docs/TRANSFERS.md).
