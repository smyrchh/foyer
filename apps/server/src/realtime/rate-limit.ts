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
