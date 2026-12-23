import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { startTurnMonitor } from './turn-monitor.js'
import { billingStart, cloudflareUsage, usageConfig } from './turn-usage.js'

const env = {
  TURN_KEY_ID: 'private-key-id',
  TURN_KEY_API_TOKEN: 'relay-only-secret',
  TURN_ACCOUNT_ID: 'a'.repeat(32),
  TURN_ANALYTICS_TOKEN: 'read-only-analytics',
  TURN_BUDGET_GB: '100',
  TURN_BILLING_DAY: '15',
}
const now = Date.parse('2026-12-20T12:00:00Z')
const interval = 15 * 60_000
function row(gb: number, when = Date.now() - 300_000) {
  return {
    dimensions: { datetimeFiveMinutes: new Date(when).toISOString() },
    avg: { concurrentConnectionsFiveMinutes: 1.5 },
    sum: { ingressBytes: 100, egressBytes: gb * 1e9 },
  }
}
const response = (rows: unknown[], errors?: object[]) =>
  Response.json({
    errors,
    data: { viewer: { accounts: [{ callsTurnUsageAdaptiveGroups: rows }] } },
  })
const request = vi.fn<typeof fetch>()
const logs: string[] = []
const events = (event: string) =>
  logs.map((line) => JSON.parse(line)).filter((item) => item.event === event)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  request.mockReset()
  vi.stubGlobal('fetch', request)
  logs.length = 0
  vi.spyOn(console, 'info').mockImplementation((line) => {
    logs.push(line)
  })
  vi.spyOn(console, 'warn').mockImplementation((line) => {
    logs.push(line)
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('uses UTC billing boundaries, including month end and year rollover', () => {
  expect(billingStart(Date.parse('2026-01-01T00:00Z'), 15)).toBe('2025-12-15')
  expect(billingStart(Date.parse('2024-03-30T00:00Z'), 31)).toBe('2024-02-29')
  expect(billingStart(Date.parse('2026-02-28T00:00Z'), 31)).toBe('2026-02-28')
})

it('rejects incomplete settings, invalid budgets and use of a relay secret as analytics credentials', () => {
  for (const patch of [
    { TURN_BILLING_DAY: '32' },
    { TURN_BUDGET_GB: '0' },
    { TURN_ANALYTICS_TOKEN: env.TURN_KEY_API_TOKEN },
    { TURN_ALERT_PERCENTAGES: '50,49,90,100' },
    { TURN_ACCOUNT_ID: '' },
  ])
    expect(usageConfig({ ...env, ...patch })).toBeUndefined()
  const monitor = startTurnMonitor({
    ...env,
    TURN_KEY_ID: '',
    TURN_KEY_API_TOKEN: '',
    TURN_URLS: 'turn:example.org',
  })
  monitor.completed('direct')
  monitor.completed('relayed')
  monitor.completed('unknown')
  monitor.stop()
  expect(events('turn.config')).toMatchObject([
    { provider: 'coturn', analytics: 'invalid-configuration' },
  ])
  expect(events('turn.routes')).toMatchObject([
    { direct: 1, relayed: 1, unknown: 1 },
  ])
  expect(request).not.toHaveBeenCalled()
})

it('queries only aggregate account metrics, sorts daily totals and prices egress only', async () => {
  request.mockResolvedValueOnce(
    response([row(15), row(2, now - 86400000), row(3, now - 600_000)]),
  )
  const metrics = await cloudflareUsage(
    usageConfig(env)!,
    now,
    new AbortController().signal,
  )
  expect(metrics).toMatchObject({
    averageConnections5m: 1.5,
    ingressBytes: 300,
    egressBytes: 20e9,
    percent: 20,
    estimatedGrossUSD: 1,
    stale: false,
    daily: [
      { date: '2026-12-19', egressBytes: 2e9 },
      { date: '2026-12-20', egressBytes: 18e9 },
    ],
  })
  const [url, init] = request.mock.calls[0]
  expect(url).toBe('https://api.cloudflare.com/client/v4/graphql')
  expect(init?.headers).toMatchObject({
    Authorization: 'Bearer ' + env.TURN_ANALYTICS_TOKEN,
  })
  const body = JSON.parse(String(init?.body))
  expect(body.variables).toEqual({
    accountId: env.TURN_ACCOUNT_ID,
    dateFrom: '2026-12-15',
    dateTo: '2026-12-20',
  })
  expect(body.query).not.toMatch(/username|keyId|customIdentifier/)
})

it('never counts partial, duplicate, invalid or out-of-window buckets', async () => {
  for (const bad of [
    response([row(7)], [{ message: 'partial' }]),
    response([row(1), row(1)]),
    response([row(-1)]),
    response([row(1, now + 60000)]),
    response([row(1, now - 10 * 86400000)]),
    new Response('', { status: 403 }),
  ]) {
    request.mockResolvedValueOnce(bad)
    await expect(
      cloudflareUsage(usageConfig(env)!, now, new AbortController().signal),
    ).rejects.toThrow()
  }
})

it('distinguishes missing, zero, stale and recovered data without logging secrets or repeating errors', async () => {
  request
    .mockResolvedValueOnce(response([]))
    .mockResolvedValueOnce(response([row(0)]))
    .mockResolvedValueOnce(response([row(0, now - 3600000)]))
    .mockRejectedValueOnce(new Error(env.TURN_ANALYTICS_TOKEN))
    .mockResolvedValueOnce(
      response([row(40)], [{ message: env.TURN_KEY_API_TOKEN }]),
    )
    .mockImplementation(async () => response([row(5)]))
  const monitor = startTurnMonitor(env)
  await vi.advanceTimersByTimeAsync(5 * interval)
  monitor.stop()
  expect(events('turn.usage')).toMatchObject([
    { status: 'unavailable', reason: 'no-observations', lastEgressBytes: null },
    { status: 'fresh', egressBytes: 0 },
    { status: 'stale', averageConnections5m: null },
    { status: 'stale', reason: 'request-failed', lastEgressBytes: 0 },
    { status: 'fresh', egressBytes: 5e9 },
  ])
  for (const secret of [
    env.TURN_KEY_ID,
    env.TURN_KEY_API_TOKEN,
    env.TURN_ACCOUNT_ID,
    env.TURN_ANALYTICS_TOKEN,
  ])
    expect(logs.join('')).not.toContain(secret)
})

it('warns once per level through corrections, resets each cycle and never disables TURN', async () => {
  const values = [49, 50, 50, 75, 70, 75, 91, 101, 102, 100]
  request.mockImplementation(async () => response([row(values.shift()!)]))
  const monitor = startTurnMonitor(env)
  await vi.advanceTimersByTimeAsync(8 * interval)
  expect(events('turn.budget').map((item) => item.severity)).toEqual([
    'info',
    'elevated',
    'critical',
    'budget-reached',
  ])
  vi.setSystemTime(new Date('2027-01-16T00:00:00Z'))
  await vi.advanceTimersByTimeAsync(interval)
  monitor.stop()
  expect(events('turn.budget').map((item) => item.threshold)).toEqual([
    50, 75, 90, 100, 100,
  ])
  expect(request).toHaveBeenCalledTimes(10)
})

it('honors custom thresholds, skips overlapping polls and aborts on shutdown', async () => {
  request.mockResolvedValueOnce(response([row(21)])).mockImplementation(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new Error('cancelled')),
        )
      }),
  )
  const monitor = startTurnMonitor({
    ...env,
    TURN_ALERT_PERCENTAGES: '10,20,30,100',
  })
  await vi.advanceTimersByTimeAsync(2 * interval)
  expect(events('turn.budget')).toMatchObject([{ threshold: 20 }])
  expect(request).toHaveBeenCalledTimes(2)
  monitor.stop()
  expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true)
  await vi.advanceTimersByTimeAsync(interval)
  expect(request).toHaveBeenCalledTimes(2)
  expect(events('turn.usage')).toHaveLength(1)
})
