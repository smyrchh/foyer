import { z } from 'zod'

const GB = 1_000_000_000
// Cloudflare self-serve Realtime outbound rate, before any shared allowance.
const usdPerGB = 0.05
const limit = 10000
const bytes = z.number().int().nonnegative()
const bucket = z.object({
  dimensions: z.object({ datetimeFiveMinutes: z.iso.datetime() }),
  avg: z
    .object({
      concurrentConnectionsFiveMinutes: z.number().nonnegative().nullable(),
    })
    .nullable(),
  sum: z.object({ egressBytes: bytes, ingressBytes: bytes }),
})
const responseSchema = z.object({
  // GraphQL can return a successful HTTP status with partial data.
  errors: z.array(z.unknown()).length(0).nullish(),
  data: z.object({
    viewer: z.object({
      accounts: z.tuple([
        z.object({
          callsTurnUsageAdaptiveGroups: z.array(bucket).max(limit - 1),
        }),
      ]),
    }),
  }),
})

const config = z.object({
  account: z.string().regex(/^[a-fA-F0-9]{32}$/),
  token: z.string().min(1).max(4096).regex(/^\S+$/),
  billingDay: z.coerce.number().int().min(1).max(31),
  budgetGB: z.coerce.number().positive().max(1e7),
  thresholds: z
    .array(z.coerce.number().positive().max(100))
    .length(4)
    .refine((t) => t[0] < t[1] && t[1] < t[2] && t[2] < t[3] && t[3] === 100),
})
export type UsageConfig = z.infer<typeof config>

export function usageConfig(env: NodeJS.ProcessEnv) {
  const settings = config.safeParse({
    account: env.TURN_ACCOUNT_ID?.trim(),
    token: env.TURN_ANALYTICS_TOKEN?.trim(),
    billingDay: env.TURN_BILLING_DAY,
    budgetGB: env.TURN_BUDGET_GB,
    thresholds: (env.TURN_ALERT_PERCENTAGES?.trim() || '50,75,90,100').split(
      ',',
    ),
  })
  if (
    !settings.success ||
    settings.data.token === env.TURN_KEY_API_TOKEN?.trim()
  )
    return
  return settings.data
}

const date = (ms: number) => new Date(ms).toISOString().slice(0, 10)

export function billingStart(now: number, day: number) {
  const today = new Date(now)
  const start = (month: number) => {
    const year = today.getUTCFullYear()
    const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
    return Date.UTC(year, month, Math.min(day, last))
  }
  const month = today.getUTCMonth()
  const thisMonth = start(month)
  return date(thisMonth <= now ? thisMonth : start(month - 1))
}

export async function cloudflareUsage(
  config: UsageConfig,
  now: number,
  signal: AbortSignal,
) {
  const from = billingStart(now, config.billingDay)
  const to = date(now)
  // One grouping dimension, at most 31 * 288 unique rows. Include all
  // TURN keys on the account so rotation doesn't hide previous usage.
  const query = `query Usage($accountId: String!, $dateFrom: Date!, $dateTo: Date!) {
    viewer { accounts(filter: { accountTag: $accountId }) {
      callsTurnUsageAdaptiveGroups(limit: ${limit}, filter: {date_geq: $dateFrom, date_leq: $dateTo}) {
        dimensions { datetimeFiveMinutes }
        avg { concurrentConnectionsFiveMinutes }
        sum { ingressBytes egressBytes }
      }
    } }
  }`
  const response = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: {
      Authorization: 'Bearer ' + config.token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      query,
      variables: { accountId: config.account, dateFrom: from, dateTo: to },
    }),
  })
  if (!response.ok) throw new Error('TURN analytics unavailable')
  const result = responseSchema.parse(await response.json())
  const rows = result.data.viewer.accounts[0].callsTurnUsageAdaptiveGroups
  if (!rows.length) return null
  const daily = new Map<
    string,
    { date: string; ingressBytes: number; egressBytes: number }
  >()
  const seen = new Set<number>()
  let ingressBytes = 0,
    egressBytes = 0,
    latest = 0
  let connections: number | null = null
  for (const row of rows) {
    const time = Date.parse(row.dimensions.datetimeFiveMinutes)
    const day = date(time)
    if (day < from || time > now || seen.has(time))
      throw new Error('Unexpected TURN bucket')
    seen.add(time)
    if (time > latest) {
      latest = time
      connections = row.avg?.concurrentConnectionsFiveMinutes ?? null
    }
    const total = daily.get(day) ?? {
      date: day,
      ingressBytes: 0,
      egressBytes: 0,
    }
    total.ingressBytes += row.sum.ingressBytes
    total.egressBytes += row.sum.egressBytes
    daily.set(day, total)
    ingressBytes += row.sum.ingressBytes
    egressBytes += row.sum.egressBytes
  }
  if (!Number.isSafeInteger(ingressBytes) || !Number.isSafeInteger(egressBytes))
    throw new Error('Unexpected TURN totals')
  const stale = now - latest > 30 * 60_000
  const egressGB = egressBytes / GB
  return {
    from,
    through: to,
    latestBucket: new Date(latest).toISOString(),
    stale,
    averageConnections5m: stale ? null : connections,
    ingressBytes,
    egressBytes,
    budgetGB: config.budgetGB,
    percent: (100 * egressGB) / config.budgetGB,
    estimatedGrossUSD: Number((egressGB * usdPerGB).toFixed(4)),
    daily: [...daily.values()].sort((a, b) => a.date.localeCompare(b.date)),
  }
}
