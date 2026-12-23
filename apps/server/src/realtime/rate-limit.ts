import { isIP } from 'node:net'

// Each event family gets its own budget. An identity keeps its budget across
// reconnects, but a stream of one-time anonymous users cannot grow it forever.
export function operationLimit(max: number, capacity = 4096) {
  const windows = new Map<string, number[]>()
  return (id: string, now = Date.now()) => {
    const cutoff = now - 60_000
    // Successful operations move a key to the end, so the first live key
    // also bounds the sweep. Never evict an active budget to admit a new ID.
    for (const [key, times] of windows) {
      if (times[times.length - 1] > cutoff) break
      windows.delete(key)
    }
    const times = windows.get(id)
    if (!times && windows.size >= capacity) return false
    const recent = times?.filter((at) => at > cutoff) ?? []
    if (recent.length >= max) return false
    recent.push(now)
    windows.delete(id)
    windows.set(id, recent)
    return true
  }
}

/**
 * Render web services receive public traffic through Cloudflare and Render's
 * ingress. In production, Cloudflare overwrites CF-Connecting-IP before it
 * reaches the origin. Do not use X-Forwarded-For: callers can supply its
 * leftmost entries, and Express must not trust an unknown proxy hop count.
 */
export function clientRateLimitKey(
  headers: Record<string, string | string[] | undefined>,
  remoteAddress: string | undefined,
  trustCloudflare: boolean,
) {
  const forwarded = headers['cf-connecting-ip']
  const candidate = typeof forwarded === 'string' ? forwarded.trim() : ''
  if (trustCloudflare && isIP(candidate)) return `ip:${candidate}`

  // The socket address is authoritative when no trusted platform header is
  // available. On Render this may group requests at the proxy, which is safer
  // than trusting a caller-controlled forwarding chain.
  const remote = remoteAddress?.replace(/^::ffff:/, '')
  return `peer:${remote && isIP(remote) ? remote : 'unknown'}`
}
