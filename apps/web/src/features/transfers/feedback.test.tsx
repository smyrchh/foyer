import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TransferManager } from './manager'
import { selectedRoute } from './peer'
import { Task } from './task'
import TransferRow from './TransferRow'

const peer = crypto.randomUUID()
const self = crypto.randomUUID()
const roomId = crypto.randomUUID()
const manager = () =>
  new TransferManager(
    {
      roomId,
      hostUserId: peer,
      status: 'open',
      maxParticipants: 3,
      participants: [
        { userId: peer, username: 'Rin', online: true, isHost: true },
      ],
    },
    self,
  )
function download(from = peer) {
  return new Task(
    {
      key: crypto.randomUUID(),
      room: roomId,
      peer: from,
      self,
      version: 1,
      id: crypto.randomUUID(),
      token: crypto.randomUUID(),
      direction: 'receive',
      file: {
        name: 'Sky.mp4',
        size: 8 * 1048576,
        blockSize: 1048576,
        hash: 'a'.repeat(64),
      },
      created: Date.now(),
      touched: Date.now(),
      phase: 'pending',
    },
    'offered',
  )
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('uses only the selected, successful ICE pair and classifies relay at either end', () => {
  const stats = new Map<string, object>([
    [
      'ignored',
      { type: 'candidate-pair', nominated: true, localCandidateId: 'relay' },
    ],
    ['relay', { candidateType: 'relay' }],
    ['host', { candidateType: 'host' }],
    ['ice', { type: 'transport', selectedCandidatePairId: 'pair' }],
  ])
  const read = () => selectedRoute(stats as RTCStatsReport)
  expect(read()).toBe('unknown')
  const pair = {
    localCandidateId: 'host',
    remoteCandidateId: 'relay',
    state: 'in-progress',
  }
  stats.set('pair', pair)
  expect(read()).toBe('unknown')
  pair.state = 'succeeded'
  expect(read()).toBe('relayed')
  pair.remoteCandidateId = 'host'
  expect(read()).toBe('direct')
  pair.localCandidateId = 'relay'
  expect(read()).toBe('relayed')
  stats.delete('relay')
  expect(read()).toBe('unknown')
})

it('explains relay use and lets a stalled transfer retry without losing committed bytes', () => {
  vi.useFakeTimers()
  const m = manager(),
    t = download()
  t.m.phase = 'accepted'
  m.tasks.push(t)
  t.move('connecting')
  t.move('transferring')
  vi.advanceTimersByTime(25000)
  expect(t.warning).toBeUndefined()
  t.progress(1048576)
  t.route = 'relayed'
  const row = () => <TransferRow m={m} t={t} />
  const view = render(row())
  expect(screen.getByText(/Using a TURN relay/)).toBeInTheDocument()
  vi.advanceTimersByTime(19999)
  expect(t.warning).toBeUndefined()
  vi.advanceTimersByTime(1)
  t.route = 'direct'
  view.rerender(row())
  expect(screen.queryByText(/Using a TURN relay/)).toBeNull()
  expect(screen.getByText(/No new blocks verified/)).toBeInTheDocument()
  t.activity = Date.now()
  expect(t.warning).toBe('receiving')
  t.progress(2097152)
  expect(t.warning).toBeUndefined()
  vi.advanceTimersByTime(20000)
  fireEvent.click(screen.getByText('Retry'))
  expect(t.status).toBe('waiting for sender')
  expect(t.bytes).toBe(2097152)
  expect(t.route).toBe('unknown')
})

it('separates disk work, paused states, checking and recovery from a stuck channel', () => {
  vi.useFakeTimers()
  const t = download()
  t.move('connecting')
  t.move('transferring')
  t.progress(0)
  vi.advanceTimersByTime(30000)
  Object.defineProperty(t, 'flow', { value: { diskBusy: true } })
  expect(t.warning).toBe('disk')
  for (const state of [
    'verifying',
    'paused',
    'reconnecting',
    'connecting',
  ] as const) {
    expect(t.move(state)).toBe(true)
    vi.advanceTimersByTime(60000)
    expect(t.warning).toBeUndefined()
  }
})

it('estimates from recent completed downloads by this sender, excluding restored bytes and idle time', () => {
  vi.useFakeTimers()
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now())
  const m = manager(),
    t = download(),
    offer = download()
  m.tasks.push(t, offer)
  t.move('connecting')
  t.move('transferring')
  vi.advanceTimersByTime(60000)
  t.progress(4 * 1048576)
  for (let block = 5; block <= 8; block++) {
    vi.advanceTimersByTime(1000)
    t.progress(block * 1048576)
  }
  t.move('verifying')
  expect(m.estimatedSeconds(offer)).toBeUndefined()
  t.m.received = Date.now()
  t.move('completed')
  expect(m.estimatedSeconds(offer)).toBe(8)
  expect(m.estimatedSeconds(download(crypto.randomUUID()))).toBeUndefined()
  render(<TransferRow m={m} t={offer} />)
  expect(
    screen.getByText(/Estimated download time under a minute/),
  ).toBeInTheDocument()
  vi.advanceTimersByTime(3600000)
  expect(m.estimatedSeconds(offer)).toBeUndefined()
})
