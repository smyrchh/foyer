import type { TransferRoute } from '@foyer/contracts'
import { billingStart, cloudflareUsage, usageConfig } from './turn-usage.js'

const pollMs = 15 * 60_000
const severity = ['info', 'elevated', 'critical', 'budget-reached'] as const

// Private operator logs only. No metrics endpoint, room labels or peer identifiers.
export function startTurnMonitor(env: NodeJS.ProcessEnv) {
  const provider =
    env.TURN_KEY_ID?.trim() && env.TURN_KEY_API_TOKEN?.trim()
      ? 'cloudflare'
      : env.TURN_URLS?.trim()
        ? 'coturn'
        : 'none'
  const config = provider === 'cloudflare' ? usageConfig(env) : undefined
  const requested = [
    env.TURN_ACCOUNT_ID,
    env.TURN_ANALYTICS_TOKEN,
    env.TURN_BILLING_DAY,
    env.TURN_BUDGET_GB,
    env.TURN_ALERT_PERCENTAGES,
  ].some((value) => value?.trim())
  console.info(
    JSON.stringify({
      event: 'turn.config',
      provider,
      relayOnly: env.TURN_RELAY_ONLY === 'true',
      analytics: config
        ? 'enabled'
        : requested
          ? 'invalid-configuration'
          : 'disabled',
    }),
  )
  const counts = { direct: 0, relayed: 0, unknown: 0 }
  let dirty = false
  const flushRoutes = () => {
    if (!dirty) return
    console.info(
      JSON.stringify({
        event: 'turn.routes',
        scope: 'receiver-reports-since-boot',
        ...counts,
      }),
    )
    dirty = false
  }
  const shutdown = new AbortController()
  let period = ''
  let highest = -1
  let pending = false
  let previousStatus = ''
  let cached: Awaited<ReturnType<typeof cloudflareUsage>> = null

  async function tick() {
    flushRoutes()
    if (!config || pending || shutdown.signal.aborted) return
    const now = Date.now()
    const start = billingStart(now, config.billingDay)
    if (period !== start) {
      period = start
      highest = -1
      cached = null
      previousStatus = ''
    }
    pending = true
    let usage: typeof cached | undefined
    try {
      usage = await cloudflareUsage(
        config,
        now,
        AbortSignal.any([shutdown.signal, AbortSignal.timeout(12_000)]),
      )
    } catch {
      // Do not log upstream errors, request headers or GraphQL payloads.
      usage = undefined
    } finally {
      pending = false
    }
    if (
      shutdown.signal.aborted ||
      billingStart(Date.now(), config.billingDay) !== period
    )
      return
    if (!usage) {
      const reason = usage === null ? 'no-observations' : 'request-failed'
      const status = cached ? 'stale' : 'unavailable'
      if (previousStatus !== reason)
        console.warn(
          JSON.stringify({
            event: 'turn.usage',
            status,
            reason,
            from: start,
            lastObserved: cached?.latestBucket ?? null,
            lastEgressBytes: cached?.egressBytes ?? null,
          }),
        )
      previousStatus = reason
      return
    }
    const { daily, ...totals } = usage
    const status = usage.stale ? 'stale' : 'fresh'
    const includeHistory =
      !cached || cached.through !== usage.through || previousStatus !== status
    // An idle account can keep returning the same old bucket.
    if (
      includeHistory ||
      cached?.latestBucket !== usage.latestBucket ||
      cached?.egressBytes !== usage.egressBytes ||
      cached.ingressBytes !== usage.ingressBytes ||
      cached.averageConnections5m !== usage.averageConnections5m
    )
      console.info(
        JSON.stringify({
          event: 'turn.usage',
          status,
          ...totals,
          daily: includeHistory ? daily : undefined,
        }),
      )
    cached = usage
    previousStatus = status

    // Alert at the highest level crossed per poll. A correction below the
    // threshold must not re-arm it during this billing period.
    const level = config.thresholds.filter((t) => usage.percent >= t).length - 1
    if (level > highest) {
      highest = level
      const message = JSON.stringify({
        event: 'turn.budget',
        severity: severity[level],
        threshold: config.thresholds[level],
        status,
        ...totals,
      })
      if (level === 0) console.info(message)
      else console.warn(message)
    }
  }

  void tick()
  const timer = setInterval(() => void tick(), pollMs)
  timer.unref()
  return {
    completed(route: TransferRoute['route']) {
      counts[route]++
      dirty = true
    },
    stop() {
      clearInterval(timer)
      shutdown.abort()
      flushRoutes()
    },
  }
}
