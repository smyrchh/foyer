import { expect, it } from 'vitest'
import { parseInvite, shortInvite } from './invite'

it('round-trips the complete room ID in compact and original invitations', () => {
  const id = 'ffffffff-ffff-4fff-bfff-ffffffffffff'
  const short = shortInvite(id)
  expect(short).toMatch(/^\/r\/[\w-]{22}$/)
  for (const path of [short, '/room/' + id, '/room/' + id + '/music'])
    expect(parseInvite('https://example.test' + path + '?ref=a')).toBe(id)
  expect(parseInvite('  ' + short.slice(3) + '  ')).toBe(id)
  expect(parseInvite('javascript:' + short)).toBeNull()
  expect(parseInvite('file://' + short)).toBeNull()
  expect(parseInvite(id.toUpperCase())).toBe(id)
})

it('rejects truncated, noncanonical or malformed invitation codes', () => {
  const path = shortInvite('ffffffff-ffff-4fff-bfff-ffffffffffff')
  for (const invalid of [
    path.slice(0, -1),
    path.slice(0, -1) + 'x',
    path + 'x',
    '/r/%',
    '/room/foo',
    '',
  ])
    expect(parseInvite(invalid)).toBeNull()
})
