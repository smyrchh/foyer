# Reporting security issues

Use GitHub’s **Report a vulnerability** action under Security if enabled. If unavailable, ask the repository owner for a private contact channel without publishing details. Avoid public issues for exploit steps, active room IDs, session tokens, TURN credentials, ICE addresses and private media.

Include the affected commit, browser, role, minimal steps using synthetic media and the expected authorization boundary. Redact screenshots and omit raw Playwright traces. Test against your own local fixture or isolated database.

## Running safely

- Share invites privately. Anyone with a link can try to join. Names do not establish identity.
- Only accept files from trusted participants. A matching hash proves consistency with the offered bytes. It cannot establish safety.
- Direct peers may learn network addresses. Relays can carry encrypted bytes. Signaling includes private metadata.
- Keep Supabase privileged keys and permanent TURN secrets on the server. Rotate exposed credentials at their issuer and remove leaked traces from circulation.
- Read [trust boundaries](docs/architecture/security.md) and the [local Docker warning](supabase/README.md) before exposing a development environment.
