import { roomIdSchema } from '@afterhours/contracts'

// Encode all 128 UUID bits. Truncating a private invitation would lose entropy.
export function shortInvite(id: string) {
  const bytes = roomIdSchema.parse(id).replaceAll('-', '').match(/../g)!
  return (
    '/r/' +
    btoa(bytes.map((byte) => String.fromCharCode(parseInt(byte, 16))).join(''))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .slice(0, 22)
  )
}

export function parseInvite(input: string) {
  const target = input.trim()
  if (roomIdSchema.safeParse(target).success) return target.toLowerCase()
  try {
    const url = new URL(
      /^[\w-]{22}$/.test(target) ? '/r/' + target : target,
      location.origin,
    )
    if (!['http:', 'https:'].includes(url.protocol)) return null
    const path = url.pathname
    const room = /^\/room\/([^/]+)(?:\/music)?\/?$/.exec(path)?.[1]
    if (room && roomIdSchema.safeParse(room).success) return room.toLowerCase()
    const code = /^\/r\/([\w-]{22})\/?$/.exec(path)?.[1]
    if (!code) return null
    const hex = Array.from(
      atob(code.replaceAll('-', '+').replaceAll('_', '/')),
      (c) => c.charCodeAt(0).toString(16).padStart(2, '0'),
    ).join('')
    const id = [
      hex.slice(0, 8),
      hex.slice(8, 12),
      hex.slice(12, 16),
      hex.slice(16, 20),
      hex.slice(20),
    ].join('-')
    if (roomIdSchema.safeParse(id).success && shortInvite(id) === '/r/' + code)
      return id
  } catch {
    /* Invalid URL or base64. */
  }
  return null
}

export function forgetRoom(id: string) {
  if (localStorage.getItem('afterhours.lastRoom') === id)
    localStorage.removeItem('afterhours.lastRoom')
  localStorage.removeItem('afterhours.room.' + id)
}

export function rememberRoom(id: string) {
  localStorage.setItem('afterhours.room.' + id, '1')
  localStorage.setItem('afterhours.lastRoom', id)
}

export function isUnavailable(code: string) {
  return ['ROOM_EXPIRED', 'ROOM_CLOSED', 'ROOM_NOT_FOUND'].includes(code)
}
