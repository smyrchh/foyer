# WebRTC TURN for peer file transfer

Foyer already has private Socket.IO transfer signaling and an authenticated,
rate-limited ICE configuration request. Socket.IO carries small control
messages only. Files travel through WebRTC DataChannels, never
through Socket.IO, Render request bodies, Supabase Storage or another app
server. This page describes deployment and the protocol boundary; it is not a
claim that every production transfer path has been validated on every network.

## Recommended infrastructure

For the current small room size, start with managed TURN (the code supports
Cloudflare Realtime TURN), because it avoids operating UDP relay ports. Put
the provider key ID and API token only in Render's server environment. The
server requests short-lived ICE credentials and returns them only to an
authenticated room participant. Keep `TURN_RELAY_ONLY=false` so direct paths
remain preferred and TURN is fallback. Force relay only for a controlled
connectivity test.

If cost, provider choice or control makes self-hosting preferable, use a small
VPS with coturn. Do not assume a Render Web Service can host TURN: its public
service forwards one HTTP port and does not provide the UDP relay port range
needed by a TURN server.

## coturn deployment outline

1. Provision a VPS with a stable public IPv4 address (and IPv6 only if tested),
   current security updates, and a hostname such as `turn.example.net`.
2. Install coturn from the OS distribution or a maintained package. Use a
   dedicated service account, a restrictive firewall and unattended security
   updates.
3. Configure the public IP, realm, TLS certificate and a bounded relay port
   range. Enable the TURN REST shared-secret mechanism; never enable open
   unauthenticated relay access.
4. Permit the chosen listener and relay ports in both the VPS provider firewall
   and host firewall. Publish DNS and verify certificate names.
5. Keep `TURN_URLS` and `TURN_SECRET` on Render only. Use `turn:` URLs with
   `?transport=udp` and `?transport=tcp`, and `turns:` for TLS/TURNS. A common
   deployment uses UDP 3478 plus a restricted relay range; TCP 3478 and TLS
   5349 or TLS on 443 can help restrictive networks. Exact listener and relay
   values must match coturn and firewall rules.
6. Test direct and forced-relay sessions from genuinely different networks,
   including mobile data and a restrictive Wi-Fi. Verify allocations expire
   and quotas work.

Example firewall shape (choose and keep one explicit range):

| Port(s)             | Protocol                          | Purpose                                                  |
| ------------------- | --------------------------------- | -------------------------------------------------------- |
| `3478`              | UDP and optionally TCP            | TURN listener                                            |
| `5349` or `443`     | TCP                               | TLS/TURNS listener, if configured                        |
| e.g. `49160-49200`  | UDP (optionally TCP as supported) | Relay allocations; restrict to coturn's configured range |
| SSH management port | TCP                               | Admin access from a trusted source only                  |

Do not copy these example values without matching the coturn config and cloud
firewall. TURN relay traffic can be substantial and can exceed a small VPS
bandwidth allowance. Budget for ingress/egress, bandwidth caps and abuse.

Cloudflare's current self-serve Realtime TURN documentation lists 1,000 GB of
monthly free usage shared with Realtime SFU and then `$0.05` per GB billed on
the documented TURN egress path, including protocol overhead after successful
authentication. Review the live [TURN FAQ](https://developers.cloudflare.com/realtime/turn/faq/)
before enabling it; billing terms can change. Direct peer traffic does not
consume TURN relay bandwidth. coturn has no single fixed monthly price: budget
the chosen VPS, public IP, outbound transfer and monitoring, and compare the
provider's current egress allowance before provisioning.

## Environment variables

Use one provider mode:

| Variable             | Managed Cloudflare                                 | coturn                                             |
| -------------------- | -------------------------------------------------- | -------------------------------------------------- |
| `TURN_KEY_ID`        | Required, server-only key ID                       | Empty                                              |
| `TURN_KEY_API_TOKEN` | Required, server-only API secret                   | Empty                                              |
| `TURN_URLS`          | Empty                                              | Comma-separated `turn:`/`turns:` URLs              |
| `TURN_SECRET`        | Empty                                              | Shared secret, at least 24 characters, server-only |
| `STUN_URLS`          | Optional; code has a Cloudflare STUN default       | Optional STUN URLs                                 |
| `TURN_RELAY_ONLY`    | `false` normally; `true` for controlled relay test | Same                                               |

Never place TURN secrets in `VITE_*`, Pages build variables, source control,
room metadata or logs. `TURN_RELAY_ONLY=true` requires working TURN and makes
sessions fail if relay credentials are absent.

## Operator monitoring

Use the [usage and budget guide](../operations/turn-usage.md) to confirm the configured provider, enable account-level Cloudflare analytics and set an independent billing alert. A budget warning does not stop relays. TURN credentials and analytics tokens have different permissions.

## ICE/signaling flow

1. Both clients authenticate through Supabase and join the same room.
2. A client requests ICE configuration over the authenticated Socket.IO
   channel. The server checks active room membership and issues short-lived
   credentials.
3. Participants exchange bounded, versioned SDP and ICE messages through
   private, server-validated signaling. Never broadcast SDP/candidates to the
   whole room.
4. ICE checks candidate pairs. When the selected pair uses a relay, TURN
   forwards encrypted WebRTC traffic. Foyer stores the received copy in the browser.
5. DataChannel disconnect/restart renegotiates with attempt IDs and bounded
   retries; transfer checkpoints, not socket state, determine what remains.

The browser-side URL is the existing `VITE_SOCKET_URL`; ICE configuration is
returned by the authenticated server endpoint/event and must not be compiled
into the frontend bundle.

## DataChannel transfer requirements

Keep transfer management separate from playback synchronization. Use bounded
file slices and binary frames, explicit offer consent, independent recipient
state, `bufferedAmount` flow control, receiver credits, verified committed
checkpoints, progress from durable acknowledgements, cancellation, expiry,
and final full-file integrity verification. Resume by requesting missing
ranges after rechecking local storage. Enforce file-size/concurrency quotas and
fair per-recipient scheduling. A slow receiver must not block another peer.
Never treat an empty send buffer as completed transfer.

## Production test checklist

- Confirm `/health`, authenticated Socket.IO, room membership and the ICE
  response are successful.
- Test two peers on separate networks with relay fallback enabled.
- Run a controlled forced-relay test and verify the selected candidate pair
  reports relay in browser WebRTC diagnostics.
- Test disconnect/reconnect, cancellation, a slow receiver and simultaneous
  recipients; compare the final exported bytes to the source.
- Check provider allocation logs and quota/usage dashboards without logging
  SDP, candidate addresses, TURN credentials or filenames unnecessarily.
- Treat a `Route unknown` display as a diagnostic clue only; a working data
  channel can be direct, relayed or not yet classified.
