# When the room goes quiet

| Symptom | What to try |
| --- | --- |
| Two tabs appear as one person | Use independent profiles. Anonymous sessions are shared within a browser storage partition. |
| Invalid invite | Paste the complete link, 22-character code or UUID. Preserve case in compact codes. Remove trailing punctuation. |
| Room is full after a crash | Allow the old lease to expire. Detected disconnects normally hold a seat for up to 20 seconds. A hard crash can leave a longer lease. |
| Room expired or closed | Create a new room. Rejoin shortcuts cannot extend the 12-hour lifetime. |
| Sign-in loops | Check local anonymous auth, matching Supabase URLs, public key and browser storage. Clearing site data also deletes saved transfers. |
| Connecting indefinitely | Compare the exact frontend origin with `WEB_ORIGIN`. Check `/health` and the socket URL. Cold starts can delay entry. |
| File mismatch | Compare original size, container and cut. A renamed copy can work. A different encode often cannot. |
| Ready but silent | Click to enable playback, check local mute and choose another available audio track. Try a browser supporting the codecs. |
| Captions missing | Load the matching local SRT or VTT, check visibility and reset local offset. Styled or bitmap formats need conversion outside the app. |
| Another viewer falls behind | Open Sync insights on the affected device. Check buffering and round trip, then request a sync. A local stall does not pause everyone. |
| Transfers unavailable | Try a secure origin and a standard browser profile with workers, OPFS, IndexedDB and Web Locks. Close duplicate room tabs. |
| No route between peers | Check STUN and temporary TURN settings. A healthy socket can coexist with failed ICE. |
| Disk check or write fails | Free storage and retry. Leave headroom for export. Removing a record can delete its local copy. |
| Waiting for source file | The sender must reselect the original. A digest mismatch requires the right file or a new offer. |
| Progress reached 100% but Prepare is absent | Wait for full verification. Prepare requires a matching current room selection. A generic file can be saved. |
| Fixture fails to start | Stop any other test server on the loopback ports and clear test overrides. Install the exact Node version and rerun `npm ci`. |

[Setup](../development/setup.md) · [Reporting a problem](../../CONTRIBUTING.md)
